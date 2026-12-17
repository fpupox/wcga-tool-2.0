/**
 * Specialist skills that can be attached to an agent conversation or fix draft.
 * These are prompts and review lenses, not autonomous permissions. Every source
 * change still goes through the normal proposal, backup and verification flow.
 */
export const AGENT_SKILLS = [
  {
    id: 'code-surgeon',
    name: 'Code surgeon',
    category: 'Code',
    tagline: 'Minimal, framework-aware source patches',
    description: 'Reads the surrounding source before editing. Prefers the smallest safe search/replace, keeps the project’s conventions, and refuses ambiguous or invented file paths.',
    color: '#2f6fed',
  },
  {
    id: 'ux-ui-designer',
    name: 'UX / UI designer',
    category: 'Design',
    tagline: 'Accessible interaction and visual craft',
    description: 'Designs the interaction, not just the markup: focus, target size, type, contrast, spacing, responsive reflow and error states, while preserving the product’s visual language.',
    color: '#9b51e0',
  },
  {
    id: 'a11y-engineer',
    name: 'Accessibility engineer',
    category: 'Code',
    tagline: 'WCAG 2.2 semantics and assistive tech',
    description: 'Maps every change to the observed A/AA failure. Uses native HTML first, adds ARIA only when needed, and checks keyboard order and screen-reader expectations.',
    color: '#16865c',
  },
  {
    id: 'content-strategist',
    name: 'Content strategist',
    category: 'Content',
    tagline: 'Labels, alt text and human-readable errors',
    description: 'Writes specific, concise labels, instructions, alt text and error copy. Flags meaning that cannot be inferred from the page for human confirmation.',
    color: '#c26a16',
  },
  {
    id: 'regression-guard',
    name: 'Regression guard',
    category: 'Quality',
    tagline: 'Safety checks and rollback thinking',
    description: 'Checks that anchors are unique, unrelated behavior is preserved, and the result can be verified by a re-scan. Calls out residual risk and what a human still needs to test.',
    color: '#53657a',
  },
];

export const DEFAULT_SKILL_IDS = AGENT_SKILLS.map((skill) => skill.id);

export function listAgentSkills() {
  return AGENT_SKILLS.map(({ id, name, category, tagline, description, color }) => ({
    id, name, category, tagline, description, color, default: true,
  }));
}

export function normalizeSkillIds(value) {
  if (value === undefined || value === null) return [...DEFAULT_SKILL_IDS];
  const requested = Array.isArray(value) ? value.map(String) : [];
  const known = new Set(AGENT_SKILLS.map((skill) => skill.id));
  return [...new Set(requested.filter((id) => known.has(id)))];
}

export function buildSkillPrompt(value) {
  const ids = normalizeSkillIds(value);
  const selected = AGENT_SKILLS.filter((skill) => ids.includes(skill.id));
  if (!selected.length) return '';
  return [
    'Apply these specialist skills together:',
    ...selected.map((skill) => `- ${skill.name}: ${skill.description}`),
    'Do not mention this skill list unless it helps the user. Do not trade one accessibility requirement for another.',
  ].join('\n');
}
