export const ADA_STANDARDS_REFERENCE = {
  id: 'ada-standards',
  label: 'ADA Standards for Accessible Design',
  description: 'Built-environment reference. Not a WCAG web-content audit profile.',
  url: 'https://www.access-board.gov/ada/',
};

export const AUDIT_PROFILES = {
  wcag22aa: {
    id: 'wcag22aa',
    label: 'WCAG 2.2 AA',
    selectorLabel: 'WCAG 2.2 AA — Recommended',
    shortLabel: 'WCAG 2.2 AA',
    technicalStandard: 'wcag22aa',
    technicalLabel: 'WCAG 2.2 AA',
    legalReference: 'W3C Web Content Accessibility Guidelines 2.2',
    legalCitation: 'W3C Recommendation',
    scope: 'Web content and web applications',
    reportTitle: 'WCAG 2.2 AA accessibility audit',
    disclaimer: 'Automated and manual results do not establish legal compliance or WCAG conformance. They document the checks performed and the evidence recorded.',
  },
  'ada-title-ii': {
    id: 'ada-title-ii',
    label: 'ADA Title II — WCAG 2.1 AA',
    selectorLabel: 'ADA Title II — WCAG 2.1 AA',
    shortLabel: 'ADA Title II',
    technicalStandard: 'wcag21aa',
    technicalLabel: 'WCAG 2.1 AA',
    legalReference: '28 CFR Part 35, Subpart H',
    legalCitation: 'Americans with Disabilities Act, Title II web accessibility rule',
    scope: 'State and local government web content and mobile apps',
    reportTitle: 'ADA Title II web accessibility assessment',
    disclaimer: 'This assessment uses WCAG 2.1 AA as the technical test associated with the DOJ Title II web rule. Automated and manual results do not establish legal compliance, and exceptions or defenses may apply.',
  },
  'ada-title-iii': {
    id: 'ada-title-iii',
    label: 'ADA Title III — Accessibility assessment',
    selectorLabel: 'ADA Title III — Accessibility assessment',
    shortLabel: 'ADA Title III',
    technicalStandard: 'wcag21aa',
    technicalLabel: 'WCAG 2.1 AA (benchmark)',
    legalReference: '42 U.S.C. § 12181 et seq. (Title III)',
    legalCitation: 'Americans with Disabilities Act, Title III',
    scope: 'Places of public accommodation; commercial websites and online services',
    reportTitle: 'ADA Title III accessibility assessment',
    disclaimer: 'There is no single DOJ Title III rule that universally specifies WCAG 2.1 AA for every private website. WCAG 2.1 AA is used here as a technical benchmark, not as a legal conclusion or certification.',
  },
  section508: {
    id: 'section508',
    label: 'Section 508 — WCAG 2.0 A/AA + ICT',
    selectorLabel: 'Section 508 — WCAG 2.0 A/AA + ICT',
    shortLabel: 'Section 508',
    technicalStandard: 'wcag20aa',
    technicalLabel: 'WCAG 2.0 Level A/AA',
    legalReference: '29 U.S.C. § 794d; 36 CFR Part 1194',
    legalCitation: 'Section 508 of the Rehabilitation Act; Revised Section 508 Standards',
    scope: 'Federal information and communication technology (ICT), including web content, software, electronic documents, support documentation and services',
    reportTitle: 'Section 508 ICT accessibility assessment',
    disclaimer: 'This assessment combines WCAG 2.0 A/AA technical checks with Section 508 ICT review items. It does not establish Section 508 compliance; agency applicability, procurement requirements and non-web ICT requirements must be reviewed separately.',
  },
};

export const AUDIT_PROFILE_IDS = Object.keys(AUDIT_PROFILES);

export const SECTION_508_REQUIREMENTS = [
  {
    id: '508-ict-scope',
    name: 'ICT scope and applicability are documented',
    level: 'Requirement',
    version: '508',
    principle: '508',
    description: 'Identify the applicable ICT, agency context, procurement path and any exceptions before treating the audit as a Section 508 assessment.',
  },
  {
    id: '508-e205-electronic-content',
    name: 'Electronic content is accessible',
    level: 'Requirement',
    version: '508',
    principle: '508',
    description: 'Review public-facing electronic documents, official communications and other applicable electronic content for accessibility. Automated page checks do not test the internal structure of PDFs and office documents.',
  },
  {
    id: '508-e207-software',
    name: 'Software and web applications meet ICT requirements',
    level: 'Requirement',
    version: '508',
    principle: '508',
    description: 'Review software and web-application interaction patterns, keyboard operation, accessible names/roles/states and assistive-technology behavior beyond the mapped web-content rules.',
  },
  {
    id: '508-e208-support',
    name: 'Support documentation and services are accessible',
    level: 'Requirement',
    version: '508',
    principle: '508',
    description: 'Check help content, support documentation, contact channels and ICT support services for accessibility and effective communication.',
  },
  {
    id: '508-302-functional-performance',
    name: 'Functional performance criteria are tested',
    level: 'Requirement',
    version: '508',
    principle: '508',
    description: 'Evaluate the ICT with assistive technology and users with visual, auditory, speech, motor and cognitive disabilities. Functional performance can require review beyond technical rule mappings.',
  },
  {
    id: '508-procurement',
    name: 'Procurement and contract accessibility requirements are recorded',
    level: 'Requirement',
    version: '508',
    principle: '508',
    description: 'Confirm the applicable accessibility requirements are included in procurement, contract, acceptance and vendor documentation. This is an agency and procurement review, not an automated web-content check.',
  },
];

export function getProfile(id, fallbackStandard = 'wcag22aa') {
  if (AUDIT_PROFILES[id]) return AUDIT_PROFILES[id];
  if (fallbackStandard === 'wcag21aa') return AUDIT_PROFILES['ada-title-ii'];
  if (fallbackStandard === 'wcag20aa') return AUDIT_PROFILES.section508;
  return AUDIT_PROFILES.wcag22aa;
}

export function profileForStandard(standard) {
  if (standard === 'wcag21aa') return AUDIT_PROFILES['ada-title-ii'];
  if (standard === 'wcag20aa') return AUDIT_PROFILES.section508;
  return AUDIT_PROFILES.wcag22aa;
}

export function getProfileSelectorOptions() {
  return AUDIT_PROFILE_IDS.map((id) => ({
    value: id,
    label: AUDIT_PROFILES[id].selectorLabel,
  }));
}

export function getProfileRequirements(profileId) {
  return profileId === 'section508' ? SECTION_508_REQUIREMENTS : [];
}

export function getRequirementById(id) {
  return SECTION_508_REQUIREMENTS.find((item) => item.id === id) || null;
}
