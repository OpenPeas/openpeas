// The single source for colours, font sizes and corner radii.
// Dark has its own set (#000 background, #1C1C1E cards), not an inversion of light.
export type Palette = {
  bg: string;
  grouped: string; // same as bg (white cards separate from the background by colour, not by shadow; every page uses this background, previously bg was a bit lighter)
  authBg: string; // background of the sign-in and sign-up pages: same as the launch screen, so nothing flashes on open
  card: string;
  text: string;
  textSub: string;
  textFaint: string;
  separator: string;
  primary: string; // main action: bright orange fill, near-black text
  primaryText: string;
  secondary: string; // secondary action: light grey fill, no border
  accent: string; // selected, links
  accentText: string;
  red: string;
  yellow: string;
  green: string;
  gray: string;
  tabBar: string;
  // darker status colours for text (the status colours themselves are for dots only; too bright to read as text)
  greenText: string;
  redText: string;
  yellowText: string;
  // round type icons (overview A)
  iconBg: string;
  iconFg: string;
  // command box background (overview I), offline banner background (overview D), problem banner background (pane #1)
  cmdBg: string;
  alertBg: string;
  troubleBg: string;
  // weak icons such as "›", the selected text in the bottom navigation, the light-red whole row of the confirm white card
  chevron: string;
  tabLabelOn: string;
  dangerBg: string;
  ringTrack: string;
  iconInk: string; // line icons in menus (#4F4C46)
  okBg: string;
  shadow: string;
  bubbleMe: string; // bubble for what you said (dark does not use orange with alpha)
  bubbleClone: string; // bubble for what the clone said: very light green (green means the clone, the same meaning as the reminder and icon on the contacts page)
  todoDot: string;
  highlight: string; // light orange background for matched text
  option: string; // option of a question: whole block light orange
  textBody: string; // explanation under an option: must be readable, darker than textSub
  okMark: string; // tick on the home page's done row
  blueBg: string; // round icon for waiting on verification
  blueFg: string;
  // consequence labels (cards waiting on you on the home page): red for things sent online or deleting; blue for changing local files; green for read-only
  riskBg: string;
  openBorder: string; // thin border of the task being expanded on the home page
  optionSoft: string; // options inside the expanded question on the home page
};

export const light: Palette = {
  bg: '#F4F2EE',
  grouped: '#F4F2EE',
  authBg: '#FAF8F3',
  card: '#FFFFFF',
  text: '#1D1C1A',
  textSub: '#6E6B65',
  textFaint: '#B9B3A8',
  separator: '#ECE8E0',
  primary: '#F77B12',
  primaryText: '#1D1C1A',
  secondary: '#F0ECE5',
  accent: '#E2701A',
  accentText: '#B4530C',
  red: '#FF5F57',
  yellow: '#FEBC2E',
  green: '#28C840',
  gray: '#B9B3A8',
  tabBar: 'rgba(255,255,255,0.94)',
  greenText: '#1E7A34',
  redText: '#C2362E',
  yellowText: '#7A5000',
  iconBg: '#FFE8D1',
  iconFg: '#D9560A',
  cmdBg: '#F5F2EC',
  alertBg: '#EFECE6',
  troubleBg: '#FFF1EE',
  chevron: '#C4BEB3',
  tabLabelOn: '#B4530C',
  dangerBg: '#FDECEA',
  ringTrack: '#EEEAE2',
  iconInk: '#4F4C46',
  okBg: '#E4F5E7',
  shadow: 'rgba(90,58,20,0.10)',
  bubbleMe: '#FFE9D2',
  bubbleClone: '#DBEFDF',
  todoDot: '#DDD8CE',
  highlight: '#FFE3B8',
  option: '#FDE6CC',
  textBody: '#45413B',
  okMark: '#2DB14F',
  blueBg: '#E6EDFA',
  blueFg: '#2552A3',
  riskBg: '#FDE7E3',
  openBorder: '#FBC699',
  optionSoft: '#FFF1E2',
};

export const dark: Palette = {
  bg: '#000000',
  grouped: '#000000',
  authBg: '#000000',
  card: '#1C1C1E',
  text: '#F5F5F7',
  textSub: '#98989F',
  textFaint: '#636366',
  separator: '#38383A',
  primary: '#F77B12',
  primaryText: '#1D1C1A',
  secondary: '#2C2C2E',
  accent: '#FF9F45',
  accentText: '#FF9F45',
  red: '#FF5F57',
  yellow: '#FEBC2E',
  green: '#30D158',
  gray: '#636366',
  tabBar: 'rgba(24,24,26,0.94)',
  // dark follows the system guidelines (iOS dark system colours), not orange with alpha over a black background
  greenText: '#30D158',
  redText: '#FF6961',
  yellowText: '#FFD60A',
  iconBg: '#2C2C2E',
  iconFg: '#FFD60A',
  cmdBg: '#2C2C2E',
  alertBg: '#2C2C2E',
  troubleBg: '#2C2C2E',
  chevron: '#636366',
  tabLabelOn: '#FF9F45',
  dangerBg: '#3A2A2A',
  ringTrack: '#38383A',
  iconInk: '#C7C7CC',
  okBg: '#1E3A24',
  shadow: 'rgba(0,0,0,0)',
  bubbleMe: '#3A3A3C',
  bubbleClone: '#1F3B28',
  todoDot: '#48484A',
  highlight: '#5A4A2A',
  option: '#553E26',
  textBody: '#D1D1D6',
  okMark: '#2DB14F',
  blueBg: '#2C2C2E',
  blueFg: '#64A0FF',
  riskBg: '#3A2A2A',
  openBorder: '#6B4A2C',
  optionSoft: '#3A3129',
};

/** Dark in the drawer (Sheet's grouped): grey background and white cards each one step lighter. bg is unchanged: many places use it to tell whether it is dark */
export const darkRaised: Palette = { ...dark, grouped: '#1C1C1E', card: '#2C2C2E', secondary: '#3A3A3C', separator: '#48484A', cmdBg: '#3A3A3C' };
/** Light in the drawer: the command box and hint box on the grey background become white (the original two greys were nearly invisible on grey; the drawer now uses the grey background of the new-task page).
 * secondary is not changed: the highlight for a pressed row inside a white card still needs it */
export const lightRaised: Palette = { ...light, cmdBg: '#FFFFFF', alertBg: '#FFFFFF' };

/** The orange of the main action: bright on top, dark below (the original orange was too light); the same as lock-screen card "Open" and Dynamic Island "Allow" */
export const primaryFill = 'linear-gradient(180deg, #FF8A1F 0%, #F26A00 100%)';
export const radius = { card: 24, decision: 26, group: 24, alert: 20, cmd: 14, button: 25, pill: 18 };
// Spacing: block gap on a page 10, above a section title 24, below a section title 10, card padding top 16 left/right 18 bottom 18, row left 18 right 16
export const space = {
  gutter: 16,
  rowMinH: 56,
  buttonH: 50,
  tapMin: 44,
  block: 10,
  sectionTop: 24,
  sectionBelow: 10,
  cardTop: 16,
  cardX: 18,
  cardBottom: 18,
  rowLeft: 18,
  rowRight: 16,
  inCard: 12,
};
export const font = { title: 34, section: 22, body: 17, sub: 15, small: 14, tiny: 13 };

/**
 * Font-size table: all text in the app is taken from here, no more ad hoc numbers.
 * Reads like print: type one size larger, looser line height (body 1.55x), titles not at the heaviest weight (700 -> 600), weights only regular, medium and semibold.
 * Used only on the conversation page and "Me" for now; other pages still use the font above and will be switched together when rolled out.
 */
export const txt = {
  /** Large page title (tasks, Me), the system large-title level, unchanged */
  page: { fontSize: 34, lineHeight: 41, fontWeight: '700' },
  /** Section title (running, recent tasks, today's suggestions) */
  section: { fontSize: 23, lineHeight: 30, fontWeight: '600' },
  /** Title of the expanded card and popup */
  big: { fontSize: 21, lineHeight: 29, fontWeight: '600' },
  /** Card title: what a task is called */
  title: { fontSize: 19, lineHeight: 27, fontWeight: '600' },
  /** Body: conversation, the question being asked, the compose box */
  body: { fontSize: 18, lineHeight: 28 },
  /** Notes, the third line on a card, small text in settings */
  sub: { fontSize: 16, lineHeight: 24 },
  /** Project name, start time, the usage and amount row */
  meta: { fontSize: 15, lineHeight: 21 },
  /** Smallest: output, the time beside a step; nothing smaller is used */
  tiny: { fontSize: 14, lineHeight: 20 },
  /** Command, file name, output (monospace; the font is given where used) */
  mono: { fontSize: 14, lineHeight: 21 },
} as const;
