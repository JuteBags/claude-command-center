// Risk tags for approval cards. These only WARN: a command with no tag is not "safe", it is just not
// recognised. The card always shows the full command.
export type RiskTag = 'cant-undo' | 'leaves-box' | 'installs' | 'privileged' | 'secrets' | 'changes-files';

export const RISK_LABEL: Record<RiskTag, string> = {
  'cant-undo': "can't undo",
  'leaves-box': 'leaves this machine',
  installs: 'installs software',
  privileged: 'needs root',
  secrets: 'touches secrets',
  'changes-files': 'changes files',
};

const RULES: [RiskTag, RegExp][] = [
  ['cant-undo', /\b(rm\s+(-\w*[rf]|--recursive|--force)|rmdir|shred|mkfs|dd\s+if=|truncate\b|git\s+(reset\s+--hard|clean\s+-\w*f|push\s+.*(--force|-f\b)|branch\s+-D|checkout\s+--\s|restore\b)|drop\s+(table|database)|docker\s+(rm|rmi|system\s+prune|volume\s+rm|compose\s+down)|kill(all)?\s|pkill\b|reboot|shutdown|poweroff|Remove-Item)\b/i],
  ['leaves-box', /\b(git\s+push|gh\s+(pr|issue|release|repo)\s+(create|merge|close|delete|comment|edit)|curl\b[^|]*\s(-X\s*(POST|PUT|PATCH|DELETE)|--data|-d\s)|wget\s+--post|scp\b|rsync\b.*:|ssh\b|npm\s+publish|twine\s+upload|docker\s+push|kubectl\s+(apply|delete)|terraform\s+apply|deploy)/i],
  ['installs', /\b(apt(-get)?\s+(install|upgrade|dist-upgrade|remove|purge)|pip3?\s+install|uv\s+(pip\s+)?(add|install)|npm\s+(i|install)\s+-g|brew\s+install|cargo\s+install|snap\s+install|curl\b.*\|\s*(ba)?sh)/i],
  ['privileged', /(^|[;&|]\s*)sudo\b|\bchmod\s+[0-7]*7[0-7]*\b|\bchown\b|systemctl\s+(stop|restart|disable|mask)/i],
  ['secrets', /(\.env\b|id_(rsa|ed25519)|\.pem\b|secrets?\.(json|ya?ml|toml)|credentials|\.ssh\/|api[_-]?key|token)/i],
];

export function riskTags(tool: string, input: any): RiskTag[] {
  const tags = new Set<RiskTag>();
  const text = tool === 'Bash' || tool === 'PowerShell' || tool === 'Monitor'
    ? String(input?.command ?? '')
    : JSON.stringify(input ?? {});
  for (const [tag, re] of RULES) if (re.test(text)) tags.add(tag);
  if (['Write', 'Edit', 'NotebookEdit', 'MultiEdit'].includes(tool)) tags.add('changes-files');
  if (tool.startsWith('mcp__') && /(send|post|create|delete|update|publish|merge)/i.test(tool)) tags.add('leaves-box');
  return [...tags];
}

/** Tags for which we never offer "Always allow" nor a lock-screen Allow. */
export const DANGER: RiskTag[] = ['cant-undo', 'leaves-box', 'installs', 'privileged', 'secrets'];
export const isDangerous = (tags: RiskTag[]) => tags.some((t) => DANGER.includes(t));
