import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.PMS_DATA_DIR = '/workspace/pms-28ibeemc/p1-test-runtime/data-p5';
const { deviceBucket, evaluateRollout, compareVersion, parseRangeHeader } = await import('../p5-test/server/device-service.js');
const { sanitizeFileName, storedRelativePath, assertArtifactFileName, hashFile, verifyArtifactSignature } = await import('../p5-test/server/artifact-storage.js');

const results = [];
const rec = (id, area, title, steps, expected, actual, status) => {
  results.push({ id, area, title, steps, expected, actual, status });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
const baseDevice = { id: 1, deviceKey: 'UNIT-01', platform: 'windows-x64', channel: 'stable', status: 'active', groupId: null };
const release = (over = {}) => ({ id: 7, platform: 'windows-x64', channel: 'stable', strategy: 'percentage', rolloutPercent: 50, rolloutConfig: '{}', ...over });

const b1 = deviceBucket('UNIT-01', 7);
const b2 = deviceBucket('UNIT-01', 7);
const b3 = deviceBucket('UNIT-01', 8);
const many = Array.from({ length: 200 }, (_, i) => deviceBucket(`UNIT-${i}`, 7));
const ratio = many.filter((x) => x < 50).length / many.length;
rec('P5-U01', '分桶', '同设备同发布稳定分桶与分布均匀', ['deviceBucket 重复调用', '200 台 50% 命中率'], '同键同值；50% 命中率 0.4–0.6', `b=${b1}/${b2}; otherRelease=${b3}; ratio=${ratio.toFixed(3)}`, b1 === b2 && b1 !== b3 && ratio > 0.4 && ratio < 0.6 ? 'PASS' : 'FAIL');

const p0 = evaluateRollout(baseDevice, release({ rolloutPercent: 0 }));
const p100 = evaluateRollout(baseDevice, release({ rolloutPercent: 100 }));
rec('P5-U02', '灰度', '百分比边界 0/100', ['evaluateRollout percent 0', 'percent 100'], '0 全不命中；100 全命中', `p0=${p0.eligible}/${p0.reason}; p100=${p100.eligible}/${p100.reason}`, p0.eligible === false && p100.eligible === true ? 'PASS' : 'FAIL');

const allow = evaluateRollout(baseDevice, release({ strategy: 'allowlist', rolloutConfig: JSON.stringify({ deviceIds: [1] }) }));
const allowNo = evaluateRollout({ ...baseDevice, id: 2 }, release({ strategy: 'allowlist', rolloutConfig: JSON.stringify({ deviceIds: [1] }) }));
const excl = evaluateRollout(baseDevice, release({ rolloutPercent: 100, rolloutConfig: JSON.stringify({ excludeDeviceIds: [1] }) }));
const plat = evaluateRollout({ ...baseDevice, platform: 'linux-x64' }, release({ rolloutPercent: 100 }));
const chan = evaluateRollout({ ...baseDevice, channel: 'beta' }, release({ rolloutPercent: 100 }));
const grp = evaluateRollout({ ...baseDevice, groupId: 5 }, release({ strategy: 'device_group', rolloutConfig: JSON.stringify({ groupIds: [5] }) }), [{ id: 5, ruleType: 'manual' }]);
const grpNo = evaluateRollout({ ...baseDevice, id: 9, groupId: null }, release({ strategy: 'device_group', rolloutConfig: JSON.stringify({ groupIds: [5] }) }), [{ id: 5, ruleType: 'manual' }]);
const okU03 = allow.eligible && !allowNo.eligible && allowNo.reason === 'NOT_IN_ALLOWLIST'
  && !excl.eligible && excl.reason === 'EXCLUDED' && !plat.eligible && plat.reason === 'PLATFORM_MISMATCH'
  && !chan.eligible && chan.reason === 'CHANNEL_MISMATCH' && grp.eligible && !grpNo.eligible && grpNo.reason === 'NOT_IN_GROUP';
rec('P5-U03', '灰度', '白名单/排除/平台/通道/设备组资格', ['逐策略调用 evaluateRollout'], '白名单内、排除、平台/通道不匹配、组内外均符合契约', `allow=${allow.eligible}/${allowNo.reason}; excl=${excl.reason}; plat=${plat.reason}; chan=${chan.reason}; grp=${grp.eligible}/${grpNo.reason}`, okU03 ? 'PASS' : 'FAIL');

const v = [compareVersion('3.2.0', '3.2'), compareVersion('3.2.1', '3.2.0'), compareVersion('3.10.0', '3.9.9'), compareVersion('2.0.0', '3.0.0'), compareVersion('', '1.0.0')];
rec('P5-U04', '版本', '版本比较：等值、补零、多段、空版本', ['compareVersion 5 组'], '3.2=3.2.0；3.2.1>；3.10>3.9；2<3；空<1', `result=${v.join(',')}`, v.join(',') === '0,1,1,-1,-1' ? 'PASS' : 'FAIL');

const r1 = parseRangeHeader('bytes=0-9', 100);
const r2 = parseRangeHeader('bytes=-10', 100);
const r3 = parseRangeHeader('bytes=90-', 100);
const r4 = parseRangeHeader('bytes=200-', 100);
const r5 = parseRangeHeader('bytes=5-1', 100);
const r6 = parseRangeHeader('', 100);
const okR = r1.start === 0 && r1.end === 9 && r1.length === 10
  && r2.start === 90 && r2.end === 99 && r3.start === 90 && r3.end === 99
  && r4.invalid === true && r5.invalid === true && r6 === null;
rec('P5-U05', 'Range', 'Range 解析：0-9/-10/90-/越界/倒序/空', ['parseRangeHeader 6 组'], '正确区间；越界与倒序 invalid；空为 null', `r1=${JSON.stringify(r1)}; r2=${JSON.stringify(r2)}; r4=${r4.invalid}; r5=${r5.invalid}; r6=${r6}`, okR ? 'PASS' : 'FAIL');

const nameOk = sanitizeFileName('../../etc/passwd') === 'passwd' && sanitizeFileName('..\\..\\win.exe') === 'win.exe' && sanitizeFileName('') === 'artifact';
const pathOk = storedRelativePath({ softwareId: 2, versionId: 3, platform: 'windows-x64', sha256: 'a'.repeat(64), extension: 'exe' }) === `2/3/windows-x64/${'a'.repeat(64)}.exe`;
let extOk = false;
try { assertArtifactFileName('manifest', 'x.exe'); } catch { extOk = true; }
rec('P5-U06', '路径', '文件名清洗、相对路径与类型扩展名白名单', ['sanitize/storedRelativePath/assertArtifactFileName'], '../ 被清洗；相对路径固定；manifest 拒绝 exe', `name=${nameOk}; path=${pathOk}; ext=${extOk}`, nameOk && pathOk && extOk ? 'PASS' : 'FAIL');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p5u-'));
const file = path.join(dir, 'a.bin');
const content = Buffer.from('P5-UNIT-SIGN');
fs.writeFileSync(file, content);
const hash = await hashFile(file);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const signature = crypto.sign('RSA-SHA256', content, privateKey).toString('base64');
const publicKeys = JSON.stringify({ unit: publicKey.export({ type: 'spki', format: 'pem' }) });
const good = await verifyArtifactSignature({ filePath: file, sizeBytes: content.length, signature, signatureAlgo: 'rsa-sha256', signerKeyId: 'unit', publicKeys });
fs.writeFileSync(file, Buffer.from('TAMPERED'));
const bad = await verifyArtifactSignature({ filePath: file, sizeBytes: content.length, signature, signatureAlgo: 'rsa-sha256', signerKeyId: 'unit', publicKeys });
const unknown = await verifyArtifactSignature({ filePath: file, sizeBytes: content.length, signature, signatureAlgo: 'rsa-sha256', signerKeyId: 'missing', publicKeys });
fs.rmSync(dir, { recursive: true, force: true });
rec('P5-U07', '签名', '哈希与 RSA 原始字节验签、篡改/未知密钥失败', ['hashFile', 'verify 正确签名', '篡改后', '未知 keyId'], 'sha256 64 位；正确 true；篡改 false；未知 key reason=key', `sha=${hash.length}; good=${good.ok}; bad=${bad.ok}; unknown=${unknown.ok}/${unknown.reason}`, hash.length === 64 && good.ok === true && bad.ok === false && unknown.ok === false && unknown.reason === 'key' ? 'PASS' : 'FAIL');

const envBefore = process.env.PMS_P5_ARTIFACT;
process.env.PMS_P5_ARTIFACT = '0';
const { p5Flag } = await import('../p5-test/server/p5-flags.js');
const off = p5Flag('artifact');
process.env.PMS_P5_ARTIFACT = '1';
const on = p5Flag('artifact');
if (envBefore === undefined) delete process.env.PMS_P5_ARTIFACT; else process.env.PMS_P5_ARTIFACT = envBefore;
rec('P5-U08', '开关', '环境变量优先且布尔解析', ['PMS_P5_ARTIFACT=0/1'], '0 关闭；1 开启', `off=${off}; on=${on}`, off === false && on === true ? 'PASS' : 'FAIL');

fs.writeFileSync('/workspace/pms-28ibeemc/p1-test-runtime/results-p5-unit.json', JSON.stringify(results, null, 2));
const tally = results.reduce((a, x) => ((a[x.status] = (a[x.status] || 0) + 1), a), {});
console.log('P5 UNIT 完成', results.length, JSON.stringify(tally));
