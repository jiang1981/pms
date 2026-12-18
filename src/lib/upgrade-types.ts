/** P5 制品、升级发布、设备与覆盖的前端类型（对应 server P5a/P5b 返回结构）。 */

export interface P5Artifact {
  id: number;
  softwareId: number;
  versionId: number;
  platform: string;
  artifactType: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  clientSha256: string;
  signature: string;
  signatureAlgo: string;
  signerKeyId: string;
  status: string;
  scanStatus: string;
  backupStatus: string;
  storageTier: string;
  nasPath: string;
  uploadedBy: string;
  uploadedAt: string;
  verifiedAt: string | null;
  deletedAt: string | null;
  retentionUntil: string | null;
  downloadCount: number;
  signed: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ArtifactQuota {
  softwareId: number;
  softwareBytes: number;
  globalBytes: number;
  perSoftwareLimit: number;
  globalLimit: number;
}

export interface ArtifactsPayload {
  artifacts: P5Artifact[];
  quota: ArtifactQuota;
  platforms: string[];
  artifactTypes: string[];
  signatureMode: string;
  storageRoot: string;
}

export interface UpgradeGateIssue {
  code: string;
  label: string;
  message: string;
  overridable?: boolean;
  fatal?: boolean;
  count?: number;
  overridden?: boolean;
}

export interface UpgradeGate {
  ok: boolean;
  mode: string;
  errors: UpgradeGateIssue[];
  warnings: UpgradeGateIssue[];
  override: {
    requested: boolean;
    applied: boolean;
    allowed: boolean;
    reason: string;
    actorHasPermission: boolean;
  };
  project: { id: number; code: string; name: string; status: string } | null;
  projectId: number | null;
  closeCheck: {
    ok: boolean;
    errors: UpgradeGateIssue[];
    warnings: UpgradeGateIssue[];
    taskStats?: Record<string, number>;
  } | null;
  artifact: {
    id: number;
    platform: string;
    status: string;
    sha256: string;
    signature: boolean;
    signatureAlgo: string;
  } | null;
  checkedAt: string;
}

export interface UpgradeRelease {
  id: number;
  code: string;
  softwareId: number;
  softwareCode: string;
  softwareName: string;
  softwareOwner: string;
  versionId: number;
  version: string;
  versionStatus: string;
  artifactId: number | null;
  platform: string;
  channel: string;
  kind: string;
  allowDowngrade: boolean;
  strategy: string;
  rolloutConfig: {
    groupIds?: number[];
    deviceIds?: number[];
    excludeDeviceIds?: number[];
    platforms?: string[];
    maxPercent?: number;
  };
  rolloutPercent: number;
  approvedMaxPercent: number;
  status: string;
  statusLabel: string;
  statusReason: string;
  projectId: number | null;
  projectCode: string;
  projectName: string;
  projectStatus: string;
  projectGate: Record<string, unknown>;
  mandatory: boolean;
  minVersion: string;
  releaseNotes: string;
  approvalInstanceId: number | null;
  approvalStatus: string;
  approvalSnapshot: Record<string, unknown>;
  approvalExpiresAt: string | null;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  pausedAt: string | null;
  pauseReason: string;
  rollbackOf: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  artifact: {
    id: number;
    fileName: string;
    sizeBytes: number;
    sha256: string;
    signature: boolean;
    signatureAlgo: string;
    status: string;
    platform: string;
  } | null;
}

export interface ReleaseListPayload {
  releases: UpgradeRelease[];
  total: number;
  counts: Record<string, number>;
  page: number;
  size: number;
}

export interface ReleaseCapabilities {
  submit: boolean;
  withdraw: boolean;
  deploy: boolean;
  pause: boolean;
  resume: boolean;
  rollout: boolean;
  rollback: boolean;
  reasons: Partial<Record<'submit' | 'withdraw' | 'deploy' | 'pause' | 'resume' | 'rollout' | 'rollback', string>>;
}

export interface ReleaseDetailPayload {
  release: UpgradeRelease;
  capabilities?: ReleaseCapabilities;
  channelPointer: {
    id: number;
    softwareId: number;
    channel: string;
    platform: string;
    releaseId: number;
    version: string;
    status: string;
    updatedAt: string;
  } | null;
  approval: {
    id: number;
    status: string;
    currentStepKey: string;
    initiator: string;
    finishedBy: string;
    [key: string]: unknown;
  } | null;
  approvalNode?: {
    id: number;
    stepKey: string;
    sequence: number;
    label: string;
    reviewers: string[];
    status: string;
  } | null;
  gatePreview: UpgradeGate | null;
}

export interface UpgradeDevice {
  id: number;
  softwareId: number;
  softwareName: string;
  softwareCode: string;
  deviceKey: string;
  name: string;
  platform: string;
  arch: string;
  osVersion: string;
  channel: string;
  location: string;
  projectId: number | null;
  departmentId: number | null;
  groupId: number | null;
  groupName: string;
  status: string;
  currentVersion: string;
  currentArtifactId: number | null;
  lastSeenAt: string | null;
  enrolledAt: string | null;
  enrolledBy: string;
  notes: string;
  presence: string;
  activeTokens: number;
  createdAt: string;
  updatedAt: string;
}

export interface DeviceToken {
  id: number;
  deviceId: number;
  kind: string;
  tokenPrefix: string;
  label: string;
  status: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface UpgradeDeployment {
  id: number;
  releaseId: number;
  deviceId: number;
  attempt: number;
  fromVersion: string;
  toVersion: string;
  artifactId: number;
  bucket: number;
  status: string;
  errorCode: string;
  errorMessage: string;
  logHash: string;
  downloadedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  releaseCode?: string;
}

export interface UpgradeEvent {
  id: number;
  entityType: string;
  entityId: number;
  type: string;
  actorType: string;
  actor: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface DeviceDetailPayload {
  device: UpgradeDevice;
  tokens: DeviceToken[];
  groups: DeviceGroup[];
  deployments: UpgradeDeployment[];
  events: UpgradeEvent[];
}

export interface DeviceListPayload {
  devices: UpgradeDevice[];
  total: number;
  counts: Record<string, number>;
  page: number;
  size: number;
}

export interface DeviceGroup {
  id: number;
  key: string;
  name: string;
  description: string;
  ruleType: string;
  rule: Record<string, unknown>;
  memberCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface CoveragePayload {
  release: {
    id: number;
    code: string;
    version: string;
    channel: string;
    platform: string;
    status: string;
    rolloutPercent: number;
    approvedMaxPercent: number;
    strategy: string;
  };
  summary: {
    eligible: number;
    offered: number;
    downloading: number;
    installing: number;
    pending: number;
    upgraded: number;
    succeeded: number;
    failed: number;
    rolledBack: number;
    offline: number;
    stale: number;
    coverage: number;
    successRate: number;
    failureRate: number;
  };
  buckets: { range: string; devices: number }[];
  channels: { channel: string; devices: number }[];
  failures: { errorCode: string; count: number; lastMessage: string }[];
  devices: {
    deviceId: number;
    deviceKey: string;
    name: string;
    channel: string;
    presence: string;
    status: string;
    attempt: number;
    bucket: number;
    lastSeenAt: string | null;
    errorCode: string;
  }[];
}
