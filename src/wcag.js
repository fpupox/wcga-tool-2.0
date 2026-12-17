/**
 * WCAG 2.2 A/AA review model used by the workbench.
 * `rules` is an indicative axe-core mapping; actual coverage is calculated from
 * the rules that ran during the scan, not from this list alone.
 */
export const PRINCIPLES = [
  { id: '1', name: 'Perceivable', description: 'Information must be presentable in ways all users can perceive.' },
  { id: '2', name: 'Operable', description: 'Interface components must be operable by keyboard, pointer, voice and assistive tech.' },
  { id: '3', name: 'Understandable', description: 'Content and operation must be understandable, predictable and forgiving.' },
  { id: '4', name: 'Robust', description: 'Content must work reliably with current and future user agents.' },
];

export const CRITERIA = [
  {
    id: '1.1.1', name: 'Non-text Content', level: 'A', version: '2.0', principle: '1', auto: 'Partial',
    summary: 'Images, icons, charts and controls need a text alternative that serves the same purpose, or must be marked decorative.',
    test: 'Inspect every image, icon, chart and image button. Is meaningful content conveyed in text? Is decorative content ignored by assistive tech?',
    rules: ['image-alt', 'object-alt', 'input-image-alt', 'area-alt', 'svg-img-alt', 'role-img-alt'],
  },
  {
    id: '1.2.1', name: 'Audio-only and Video-only (Prerecorded)', level: 'A', version: '2.0', principle: '1', auto: 'Manual',
    summary: 'Prerecorded audio needs a transcript; prerecorded silent video needs an audio description or text alternative.',
    test: 'Play each audio or video asset. Is an equivalent transcript, description or text alternative available?',
  },
  {
    id: '1.2.2', name: 'Captions (Prerecorded)', level: 'A', version: '2.0', principle: '1', auto: 'Partial',
    summary: 'Prerecorded video with sound needs synchronized captions.',
    test: 'Watch the video with sound off. Do captions convey dialogue, speakers and meaningful sounds?',
    rules: ['video-caption'],
  },
  {
    id: '1.2.3', name: 'Audio Description or Media Alternative (Prerecorded)', level: 'A', version: '2.0', principle: '1', auto: 'Manual',
    summary: 'Prerecorded video needs audio description or a full text alternative for visual information.',
    test: 'Close your eyes while listening. Is all meaningful visual information conveyed?',
  },
  {
    id: '1.2.4', name: 'Captions (Live)', level: 'AA', version: '2.0', principle: '1', auto: 'Manual',
    summary: 'Live audio content needs real-time captions.',
    test: 'Join a live session. Are captions available and reasonably synchronized?',
  },
  {
    id: '1.2.5', name: 'Audio Description (Prerecorded)', level: 'AA', version: '2.0', principle: '1', auto: 'Manual',
    summary: 'Prerecorded video needs audio description of meaningful visual information.',
    test: 'Is there a described audio track or an equivalent media alternative?',
  },
  {
    id: '1.3.1', name: 'Info and Relationships', level: 'A', version: '2.0', principle: '1', auto: 'Partial',
    summary: 'Visual structure — headings, lists, tables, forms, regions — must also exist in markup.',
    test: 'Inspect the accessibility tree. Do visual relationships survive without CSS?',
    rules: ['definition-list', 'dlitem', 'list', 'listitem', 'td-headers-attr', 'th-has-data-cells', 'landmark-one-main', 'region'],
  },
  {
    id: '1.3.2', name: 'Meaningful Sequence', level: 'A', version: '2.0', principle: '1', auto: 'Partial',
    summary: 'When reading order matters, the DOM order must preserve a meaningful sequence.',
    test: 'Navigate with CSS disabled or a screen reader. Does content still read in a logical order?',
  },
  {
    id: '1.3.3', name: 'Sensory Characteristics', level: 'A', version: '2.0', principle: '1', auto: 'Manual',
    summary: 'Instructions must not rely only on shape, color, size, visual location, orientation or sound.',
    test: 'Look for instructions such as "click the green button" or "use the menu on the right". Is there a non-sensory alternative?',
  },
  {
    id: '1.3.4', name: 'Orientation', level: 'AA', version: '2.1', principle: '1', auto: 'Partial',
    summary: 'Content must not restrict display to a single orientation unless that orientation is essential.',
    test: 'Rotate a phone or narrow the window. Does the interface remain usable in both portrait and landscape?',
    rules: ['css-orientation-lock'],
  },
  {
    id: '1.3.5', name: 'Identify Input Purpose', level: 'AA', version: '2.1', principle: '1', auto: 'Partial',
    summary: 'Fields collecting personal data should expose their purpose through autocomplete tokens.',
    test: 'Inspect name, email, phone, address and payment fields. Do they have appropriate autocomplete values?',
    rules: ['autocomplete-valid'],
  },
  {
    id: '1.4.1', name: 'Use of Color', level: 'A', version: '2.0', principle: '1', auto: 'Partial',
    summary: 'Color must not be the only visual means of conveying information, indicating an action or distinguishing an element.',
    test: 'View the page in grayscale. Are links, errors, required fields and chart series still distinguishable?',
    rules: ['link-in-text-block'],
  },
  {
    id: '1.4.2', name: 'Audio Control', level: 'A', version: '2.0', principle: '1', auto: 'Partial',
    summary: 'Audio that plays automatically for more than three seconds needs a pause/stop or independent volume control.',
    test: 'Load each page. Does audio autoplay? Can it be paused or muted without changing system volume?',
    rules: ['no-autoplay-audio'],
  },
  {
    id: '1.4.3', name: 'Contrast (Minimum)', level: 'AA', version: '2.0', principle: '1', auto: 'Automated',
    summary: 'Normal text needs 4.5:1 contrast; large text needs 3:1.',
    test: 'Check body text, labels, placeholders, disabled states, buttons and text over images. Aim higher than the minimum.',
    rules: ['color-contrast'],
  },
  {
    id: '1.4.4', name: 'Resize Text', level: 'AA', version: '2.0', principle: '1', auto: 'Partial',
    summary: 'Text must scale to 200% without loss of content or functionality.',
    test: 'Zoom the browser to 200%. Does content remain readable and operable without horizontal scrolling?',
    rules: ['meta-viewport'],
  },
  {
    id: '1.4.5', name: 'Images of Text', level: 'AA', version: '2.0', principle: '1', auto: 'Manual',
    summary: 'Use real text rather than pictures of text, except for logos or where presentation is essential.',
    test: 'Inspect banners, infographics and buttons built from images. Can the text be selected and scaled?',
  },
  {
    id: '1.4.10', name: 'Reflow', level: 'AA', version: '2.1', principle: '1', auto: 'Partial',
    summary: 'Content must reflow into a 320 CSS px wide viewport without two-dimensional scrolling, except for data tables, maps and similar content.',
    test: 'Set the viewport to 320 px wide. Can the page be read without horizontal scrolling?',
  },
  {
    id: '1.4.11', name: 'Non-text Contrast', level: 'AA', version: '2.1', principle: '1', auto: 'Partial',
    summary: 'Visible UI components and meaningful graphics need at least 3:1 contrast against adjacent colors.',
    test: 'Check input borders, focus indicators, toggle states, icons and chart lines in all states.',
  },
  {
    id: '1.4.12', name: 'Text Spacing', level: 'AA', version: '2.1', principle: '1', auto: 'Manual',
    summary: 'Content must remain readable when users override line height, paragraph spacing, letter spacing and word spacing.',
    test: 'Apply the text-spacing bookmarklet or equivalent overrides. Is any text clipped, truncated or overlapped?',
  },
  {
    id: '1.4.13', name: 'Content on Hover or Focus', level: 'AA', version: '2.1', principle: '1', auto: 'Manual',
    summary: 'Tooltips and popovers triggered by hover or focus must be dismissible, hoverable and persistent.',
    test: 'Hover and focus every tooltip or popover. Can you dismiss it with Escape? Can you move the pointer into it without it disappearing?',
  },
  {
    id: '2.1.1', name: 'Keyboard', level: 'A', version: '2.0', principle: '2', auto: 'Partial',
    summary: 'All functionality must be operable through a keyboard interface.',
    test: 'Put the mouse away. Can you reach and activate every control, including custom menus, dialogs, sliders and drag interactions?',
    rules: ['scrollable-region-focusable', 'frame-focusable-content'],
  },
  {
    id: '2.1.2', name: 'No Keyboard Trap', level: 'A', version: '2.0', principle: '2', auto: 'Manual',
    summary: 'Keyboard focus must never be trapped in a component without a way to move out.',
    test: 'Tab into every widget. Can you tab out again, or use Escape where expected?',
  },
  {
    id: '2.1.4', name: 'Character Key Shortcuts', level: 'A', version: '2.1', principle: '2', auto: 'Manual',
    summary: 'Single-character keyboard shortcuts must be remappable, disableable, or active only on focus.',
    test: 'Press single letter keys across the page. Do any shortcuts fire? Can they be turned off or remapped?',
  },
  {
    id: '2.2.1', name: 'Timing Adjustable', level: 'A', version: '2.0', principle: '2', auto: 'Partial',
    summary: 'Time limits need to be adjustable, extendable or removable, with exceptions for real-time events.',
    test: 'Look for session timeouts, countdowns and rotating content. Can users turn off, adjust or extend the limit?',
    rules: ['meta-refresh'],
  },
  {
    id: '2.2.2', name: 'Pause, Stop, Hide', level: 'A', version: '2.0', principle: '2', auto: 'Partial',
    summary: 'Moving, blinking or auto-updating content that starts automatically and lasts more than five seconds must be pausable.',
    test: 'Watch carousels, tickers and animated backgrounds. Can they be paused, stopped or hidden?',
    rules: ['blink', 'marquee', 'no-autoplay-audio'],
  },
  {
    id: '2.3.1', name: 'Three Flashes or Below Threshold', level: 'A', version: '2.0', principle: '2', auto: 'Manual',
    summary: 'Content must not contain anything that flashes more than three times per second above the general flash threshold.',
    test: 'Review animations, videos and transitions for rapid flashing. Measure questionable content.',
  },
  {
    id: '2.4.1', name: 'Bypass Blocks', level: 'A', version: '2.0', principle: '2', auto: 'Partial',
    summary: 'Users must be able to skip repeated blocks of content such as navigation.',
    test: 'Reload with a keyboard. Is there a working skip link or another reliable bypass mechanism?',
    rules: ['bypass', 'region', 'landmark-one-main'],
  },
  {
    id: '2.4.2', name: 'Page Titled', level: 'A', version: '2.0', principle: '2', auto: 'Automated',
    summary: 'Every page needs a meaningful, unique title.',
    test: 'Check the browser tab and screen-reader output. Does the title identify the page and distinguish it from siblings?',
    rules: ['document-title'],
  },
  {
    id: '2.4.3', name: 'Focus Order', level: 'A', version: '2.0', principle: '2', auto: 'Partial',
    summary: 'Focus order must preserve meaning and operability.',
    test: 'Tab through the page. Does focus move in a logical order that matches the visual flow?',
    rules: ['tabindex'],
  },
  {
    id: '2.4.4', name: 'Link Purpose (In Context)', level: 'A', version: '2.0', principle: '2', auto: 'Partial',
    summary: 'Link purpose must be clear from the link text or its context.',
    test: 'Read the link list out of context. Do "Read more", "Learn more" and icon links explain their destination?',
    rules: ['link-name'],
  },
  {
    id: '2.4.5', name: 'Multiple Ways', level: 'AA', version: '2.0', principle: '2', auto: 'Manual',
    summary: 'Offer more than one way to locate a page, such as navigation, search and a sitemap.',
    test: 'Can users find a known page through search, navigation or a site map?',
  },
  {
    id: '2.4.6', name: 'Headings and Labels', level: 'AA', version: '2.0', principle: '2', auto: 'Partial',
    summary: 'Headings and labels must describe topic or purpose.',
    test: 'Review headings and form labels. Do they make sense out of context and avoid jargon?',
    rules: ['heading-order', 'empty-heading', 'form-field-multiple-labels'],
  },
  {
    id: '2.4.7', name: 'Focus Visible', level: 'AA', version: '2.0', principle: '2', auto: 'Partial',
    summary: 'Keyboard focus must be visible.',
    test: 'Tab through every control. Is the focused element clearly distinguishable, including on colored backgrounds?',
  },
  {
    id: '2.4.11', name: 'Focus Not Obscured (Minimum)', level: 'AA', version: '2.2', principle: '2', auto: 'Manual',
    summary: 'A sticky header, footer, chat widget or cookie banner must not entirely hide the focused element.',
    test: 'Tab through the page. Does focused content remain at least partially visible?',
  },
  {
    id: '2.5.1', name: 'Pointer Gestures', level: 'A', version: '2.1', principle: '2', auto: 'Manual',
    summary: 'Complex gestures such as swipes or pinches need single-pointer alternatives unless essential.',
    test: 'Try every gesture interaction with a single pointer. Is there a simpler alternative?',
  },
  {
    id: '2.5.2', name: 'Pointer Cancellation', level: 'A', version: '2.1', principle: '2', auto: 'Manual',
    summary: 'Actions should fire on pointer up, not down, and should be cancellable.',
    test: 'Press and hold on controls. Does the action wait for release or allow you to move away to cancel?',
  },
  {
    id: '2.5.3', name: 'Label in Name', level: 'A', version: '2.1', principle: '2', auto: 'Partial',
    summary: 'The accessible name must contain the visible text label.',
    test: 'Use voice control: say the visible label. Does the control activate?',
    rules: ['label-content-name-mismatch'],
  },
  {
    id: '2.5.4', name: 'Motion Actuation', level: 'A', version: '2.1', principle: '2', auto: 'Manual',
    summary: 'Functions triggered by device motion need a UI alternative and a way to disable the motion trigger.',
    test: 'Look for shake, tilt or rotate features. Is there a button alternative?',
  },
  {
    id: '2.5.7', name: 'Dragging Movements', level: 'AA', version: '2.2', principle: '2', auto: 'Manual',
    summary: 'Dragging interactions need a single-pointer alternative unless dragging is essential.',
    test: 'Try drag-and-drop, sliders and sortable lists. Can you complete the task without dragging?',
  },
  {
    id: '2.5.8', name: 'Target Size (Minimum)', level: 'AA', version: '2.2', principle: '2', auto: 'Partial',
    summary: 'Pointer targets should be at least 24 by 24 CSS px, or have sufficient spacing or an exception.',
    test: 'Check icon buttons, close buttons, inline links and form controls on touch screens.',
    rules: ['target-size'],
  },
  {
    id: '3.1.1', name: 'Language of Page', level: 'A', version: '2.0', principle: '3', auto: 'Automated',
    summary: 'The page language must be programmatically identified.',
    test: 'Inspect the html element. Does it have a valid lang attribute?',
    rules: ['html-has-lang', 'html-lang-valid', 'html-xml-lang-mismatch'],
  },
  {
    id: '3.1.2', name: 'Language of Parts', level: 'AA', version: '2.0', principle: '3', auto: 'Partial',
    summary: 'Passages in a different language need a lang attribute when pronunciation matters.',
    test: 'Look for foreign-language phrases. Are they marked with a valid lang attribute?',
    rules: ['valid-lang'],
  },
  {
    id: '3.2.1', name: 'On Focus', level: 'A', version: '2.0', principle: '3', auto: 'Manual',
    summary: 'Receiving focus must not automatically trigger a change of context.',
    test: 'Tab through controls. Does focus alone open dialogs, navigate or submit anything?',
  },
  {
    id: '3.2.2', name: 'On Input', level: 'A', version: '2.0', principle: '3', auto: 'Manual',
    summary: 'Changing a control must not automatically change context unless the user is warned.',
    test: 'Change select values, checkboxes and text fields. Does the page unexpectedly navigate or submit?',
  },
  {
    id: '3.2.3', name: 'Consistent Navigation', level: 'AA', version: '2.0', principle: '3', auto: 'Manual',
    summary: 'Navigation repeated across pages should appear in the same relative order.',
    test: 'Compare navigation across several pages. Do items stay in a predictable order?',
  },
  {
    id: '3.2.4', name: 'Consistent Identification', level: 'AA', version: '2.0', principle: '3', auto: 'Manual',
    summary: 'Components with the same function must be identified consistently.',
    test: 'Compare icons and labels with the same function across pages. Are they named and presented consistently?',
  },
  {
    id: '3.2.6', name: 'Consistent Help', level: 'A', version: '2.2', principle: '3', auto: 'Manual',
    summary: 'Help mechanisms must appear in a consistent relative order across pages.',
    test: 'Compare contact, chat and help links across pages. Are they in a consistent location?',
  },
  {
    id: '3.3.1', name: 'Error Identification', level: 'A', version: '2.0', principle: '3', auto: 'Partial',
    summary: 'Input errors must be identified in text and described to the user.',
    test: 'Submit invalid forms. Is each error described in text and associated with the field?',
    rules: ['form-field-multiple-labels'],
  },
  {
    id: '3.3.2', name: 'Labels or Instructions', level: 'A', version: '2.0', principle: '3', auto: 'Partial',
    summary: 'Inputs need labels or instructions, including format requirements.',
    test: 'Inspect every field. Is its purpose and required format clear before submission?',
    rules: ['label', 'input-button-name', 'select-name'],
  },
  {
    id: '3.3.3', name: 'Error Suggestion', level: 'AA', version: '2.0', principle: '3', auto: 'Manual',
    summary: 'When an error is detected and a correction is known, suggest it.',
    test: 'Trigger validation errors. Does the message explain how to fix the problem?',
  },
  {
    id: '3.3.4', name: 'Error Prevention (Legal, Financial, Data)', level: 'AA', version: '2.0', principle: '3', auto: 'Manual',
    summary: 'Legal, financial or data-destroying submissions need review, confirmation or reversal.',
    test: 'Complete a high-stakes flow. Is there a confirmation or undo step?',
  },
  {
    id: '3.3.7', name: 'Redundant Entry', level: 'A', version: '2.2', principle: '3', auto: 'Manual',
    summary: 'Do not ask users to re-enter information already provided in the same process unless necessary.',
    test: 'Complete a multi-step form. Is previously entered information auto-populated or selectable?',
  },
  {
    id: '3.3.8', name: 'Accessible Authentication (Minimum)', level: 'AA', version: '2.2', principle: '3', auto: 'Partial',
    summary: 'Authentication must not rely on a cognitive function test, and must support password managers and paste.',
    test: 'Try logging in with a password manager and pasting a code. Is paste blocked? Is there an alternative to memorization?',
  },
  {
    id: '4.1.2', name: 'Name, Role, Value', level: 'A', version: '2.0', principle: '4', auto: 'Partial',
    summary: 'Custom controls must expose an accessible name, role, state and value.',
    test: 'Inspect custom tabs, toggles, sliders, menus and dialogs in the accessibility tree. Can they be understood and operated?',
    rules: ['aria-allowed-attr', 'aria-required-attr', 'aria-valid-attr-value', 'aria-valid-attr', 'aria-hidden-focus', 'aria-input-field-name', 'button-name', 'select-name', 'frame-title', 'presentation-role-conflict'],
  },
  {
    id: '4.1.3', name: 'Status Messages', level: 'AA', version: '2.1', principle: '4', auto: 'Manual',
    summary: 'Status messages must be programmatically determinable without receiving focus.',
    test: 'Trigger toasts, validation summaries, cart updates and loading states. Does a screen reader announce them?',
    rules: ['aria-allowed-role'],
  },
];

export const CRITERIA_BY_ID = new Map(CRITERIA.map((c) => [c.id, c]));

export function parseWcagTags(tags = []) {
  const out = new Set();
  for (const tag of tags) {
    const match = /^wcag(\d)(\d)(\d+)$/i.exec(String(tag));
    if (match) out.add(`${match[1]}.${match[2]}.${match[3]}`);
  }
  return [...out];
}

export function criteriaForStandard(standard = 'wcag22aa') {
  const max = standard === 'wcag20aa' ? '2.0' : standard === 'wcag21aa' ? '2.1' : '2.2';
  return CRITERIA.filter((c) => {
    if (max === '2.0') return c.version === '2.0';
    if (max === '2.1') return c.version === '2.0' || c.version === '2.1';
    return true;
  });
}

export function criterionLevelLabel(criterion) {
  return `${criterion.level} · WCAG ${criterion.version}`;
}

export function getAxeTags(standard) {
  const tags = ['wcag2a', 'wcag2aa', 'best-practice'];
  if (standard !== 'wcag20aa') tags.push('wcag21a', 'wcag21aa');
  if (standard === 'wcag22aa') tags.push('wcag22a', 'wcag22aa');
  return tags;
}

export const ENABLE_AXE_RULES = ['target-size', 'css-orientation-lock', 'no-autoplay-audio', 'label-content-name-mismatch'];

/**
 * Compute the manual review state for an audit.
 * Auto statuses are explicitly cautious: "auto-pass" means only that the
 * automated rules covering that criterion ran without a finding.
 */
export function buildManualReview({ standard, findings, pages, savedChecks = [], ruleCoverage = [], extraCriteria = [] }) {
  const criteria = [...criteriaForStandard(standard), ...extraCriteria];
  const saved = new Map(savedChecks.map((c) => [c.criterion_id, c]));
  const coverage = new Set(ruleCoverage);

  const findingsByCriterion = new Map();
  for (const finding of findings) {
    for (const sc of finding.wcag || []) {
      if (!findingsByCriterion.has(sc)) findingsByCriterion.set(sc, []);
      findingsByCriterion.get(sc).push(finding);
    }
  }

  const items = criteria.map((criterion) => {
    const related = findingsByCriterion.get(criterion.id) || [];
    const failed = related.filter((f) => ['critical', 'serious', 'moderate', 'minor'].includes(f.severity));
    const review = related.filter((f) => f.severity === 'review');

    let autoStatus = 'manual';
    if (failed.length) autoStatus = 'fail';
    else if (review.length) autoStatus = 'review';
    else if (coverage.has(criterion.id)) autoStatus = 'auto-pass';

    const check = saved.get(criterion.id);
    return {
      ...criterion,
      autoStatus,
      status: check?.status || 'not-reviewed',
      note: check?.note || '',
      findings: related.map((f) => ({
        id: f.id, ruleId: f.rule_id, severity: f.severity, title: f.title, layer: f.layer,
      })),
      findingCount: related.length,
    };
  });

  const reviewed = items.filter((i) => i.status !== 'not-reviewed').length;
  const failed = items.filter((i) => i.status === 'fail' || (i.status === 'not-reviewed' && i.autoStatus === 'fail')).length;
  const review = items.filter((i) => i.status === 'not-reviewed' && i.autoStatus === 'review').length;

  return {
    criteria: items,
    progress: {
      total: items.length,
      reviewed,
      failed,
      review,
      percent: items.length ? Math.round((reviewed / items.length) * 100) : 0,
    },
  };
}
