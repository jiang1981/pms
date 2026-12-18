#!/usr/bin/env node
/**
 * P5c 制品巡检报告：
 * - 逐个 ready 制品检查文件是否存在（本地 → NAS，失败按 --retries 重试）；
 * - 重算 SHA-256 并可选验签，输出 JSON 报告与中文摘要；
 * - 有缺失/哈希不一致时退出码 1，便于接入外部巡检。
 * 用法：node scripts/p5-verify.mjs [--retries=2] [--out=path] [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const args = new Set(process.argv.slice(2));
const asJson = args.has('--json');
const retriesArg = [...args].find((item) => item.startsWith('--retries='));
const retries = Math.max(0, Number(retriesArg?.split('=')[1]) || 2);
const outArg = [...args].find((item) => item.startsWith('--out='));
const outFile = outArg ? path.resolve(outArg.slice('--out='.length)) : '';

async function main() {
  if (!process.env.PMS_DATA_DIR) process.env.PMS_DATA_DIR = path.join(ROOT, 'data');
  const { db } = await import('../server/db.js');
  const { p5Config } = await import('../server/artifact-service.js');
  const { hashFile, verifyArtifactSignature, diskWatermarkExceeded } = await import('../server/artifact-storage.js');
  const { resolveArtifactSource, artifactNasRoot, absoluteArtifactPath } = await import('../server/p5-paths.js');

  const rows = db
    .prepare(
      `SELECT id, softwareId, versionId, fileName, storedPath, sizeBytes, sha256, signature, signatureAlgo,
              signerKeyId, status, verifiedAt
       FROM softwareArtifacts WHERE status = 'ready' ORDER BY id`
    )
    .all();
  const publicKeys = String(p5Config('artifactSigningPublicKeys', '{}'));
  const items = [];
  for (const row of rows) {
    let resolved = '';
    try {
      resolved = resolveArtifactSource(row.storedPath, { retries, delayMs: 200 });
    } catch {
      resolved = '';
    }
    const exists = Boolean(resolved) && fs.existsSync(resolved);
    let actualSha256 = '';
    let signatureOk = null;
    let signatureReason = '';
    if (exists) {
      try {
        actualSha256 = await hashFile(resolved);
      } catch {
        actualSha256 = '';
      }
      if (actualSha256 && row.signature) {
        try {
          const checked = await verifyArtifactSignature({
            filePath: resolved,
            sizeBytes: Number(row.sizeBytes || 0),
            signature: row.signature,
            signatureAlgo: row.signatureAlgo,
            signerKeyId: row.signerKeyId,
            publicKeys
          });
          signatureOk = checked.ok;
          signatureReason = checked.reason || '';
        } catch (error) {
          signatureOk = false;
          signatureReason = error?.message || 'verify_failed';
        }
      }
    }
    let source = 'missing';
    if (exists) {
      const local = (() => {
        try {
          return absoluteArtifactPath(row.storedPath);
        } catch {
          return '';
        }
      })();
      source = resolved === local ? 'local' : 'nas';
    }
    items.push({
      id: row.id,
      softwareId: row.softwareId,
      versionId: row.versionId,
      fileName: row.fileName,
      status: row.status,
      exists,
      source,
      expectedSha256: row.sha256,
      actualSha256,
      hashOk: Boolean(actualSha256) && actualSha256 === row.sha256,
      signatureOk,
      signatureReason,
      sizeBytes: Number(row.sizeBytes || 0)
    });
  }
  const missing = items.filter((item) => !item.exists);
  const mismatched = items.filter((item) => item.exists && !item.hashOk);
  const signatureFailed = items.filter((item) => item.signatureOk === false);
  const report = {
    generatedAt: new Date().toISOString(),
    artifactRoot: artifactNasRoot() ? 'local+nas' : 'local',
    diskWarning: diskWatermarkExceeded(Number(p5Config('artifactDiskWatermarkPercent', 85)) || 85),
    retries,
    total: items.length,
    missing: missing.length,
    mismatched: mismatched.length,
    signatureFailed: signatureFailed.length,
    items
  };
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  }
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `[p5-verify] 巡检 ${report.total} 个制品：缺失 ${report.missing}、哈希不一致 ${report.mismatched}、验签失败 ${report.signatureFailed}`
    );
    for (const item of items) {
      const mark = !item.exists ? '缺失' : !item.hashOk ? '哈希不一致' : item.signatureOk === false ? '验签失败' : '正常';
      console.log(`  - #${item.id} ${item.fileName} · ${mark} · ${item.source}`);
    }
    if (outFile) console.log(`[p5-verify] 报告已写入 ${outFile}`);
  }
  if (missing.length || mismatched.length || signatureFailed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error('[p5-verify] 巡检失败：', error?.message || error);
  process.exitCode = 1;
});
