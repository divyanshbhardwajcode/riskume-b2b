// Fixed list of variants, so the same input always gives the same result.
const ALIASES: Record<string, string> = {
  js: 'javascript', ts: 'typescript', 'node.js': 'node', nodejs: 'node',
  'react.js': 'react', reactjs: 'react', postgres: 'postgresql',
};

export function normaliseSkill(skill: string): string {
  const key = skill.trim().toLowerCase();
  return ALIASES[key] ?? key;
}
