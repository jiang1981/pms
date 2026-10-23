import { MEMBERS } from './domain.js';
import { TRIAL_FIELDS, activeFlowSteps, flowChain, flowStepByKey } from './flow-config.js';

export { TRIAL_FIELDS };

export function reviewRoles() {
  return activeFlowSteps('softwareRelease');
}

export const ATTACHMENT_EXTENSIONS = [
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'png',
  'jpg',
  'jpeg',
  'zip',
  '7z',
  'rar',
  'txt',
  'md',
  'csv'
];

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export function roleByKey(key) {
  return flowStepByKey('softwareRelease', key);
}

export function membersForRole(label) {
  return MEMBERS.filter((member) => member.role === label);
}

export function reviewConfig() {
  return {
    roles: flowChain('softwareRelease', {}),
    notifiers: MEMBERS.map((member) => ({ name: member.name, role: member.role })),
    trialFields: TRIAL_FIELDS
  };
}

export function attachmentLabel(fileName) {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(dot + 1).toLowerCase() : '';
}

export function isTrialComplete(trial) {
  if (!trial || typeof trial !== 'object') return false;
  return TRIAL_FIELDS.every((field) => {
    const value = trial[field.key];
    return field.key === 'quantity' ? Number(value) > 0 : Boolean(value && String(value).trim());
  });
}

export function nextPendingNode(nodes) {
  return nodes
    .filter((node) => node.decision === 'pending')
    .sort((a, b) => a.sequence - b.sequence || a.id - b.id)[0] || null;
}

export function orderedNodes(nodes) {
  return [...nodes].sort((a, b) => a.sequence - b.sequence || a.id - b.id);
}
