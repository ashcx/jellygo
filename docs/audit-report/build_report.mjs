import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPORT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLAYTEST_PATH = path.join(REPORT_DIR, 'playtest_telemetry.json');
const VIEWPORT_PATH = path.join(REPORT_DIR, 'viewport_telemetry.json');
const FLASH_PATH = path.join(REPORT_DIR, 'flash_reference_data.json');
const CUE_PATH = path.join(REPORT_DIR, 'building_cue_data.json');
const OUT_HTML = path.join(REPORT_DIR, 'index.html');

const pt = JSON.parse(fs.readFileSync(PLAYTEST_PATH, 'utf8'));
const vt = JSON.parse(fs.readFileSync(VIEWPORT_PATH, 'utf8'));
const fr = JSON.parse(fs.readFileSync(FLASH_PATH, 'utf8'));
const cueData = JSON.parse(fs.readFileSync(CUE_PATH, 'utf8'));

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmt(n, digits = 1) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '-';
  return Number(n).toFixed(digits).replace(/\.0$/, '');
}

const vpOrder = [
  'desktop_1280x720',
  'fhd_1920x1080',
  'qhd_2560x1440',
  'ultrawide_2560x1080',
  'ultrashort_1600x500',
  'flash43_800x600',
  'narrow_desktop_700x900',
  'square_900x900',
  'phone_land_844x390',
  'phone_port_390x844',
];

const vpLabels = {
  desktop_1280x720: 'Desktop 1280x720 (Baseline)',
  fhd_1920x1080: 'FHD 1920x1080',
  qhd_2560x1440: 'QHD 2560x1440 (2.4x World)',
  ultrawide_2560x1080: 'Ultrawide 2560x1080 (21:9)',
  ultrashort_1600x500: 'Ultrashort 1600x500 (3.2:1)',
  flash43_800x600: 'Flash Native 800x600 (4:3)',
  narrow_desktop_700x900: 'Narrow Portrait 700x900',
  square_900x900: 'Square 900x900 (1:1)',
  phone_land_844x390: 'Mobile Landscape 844x390',
  phone_port_390x844: 'Mobile Portrait 390x844',
};

const ISSUES = [
  {
    id: 'ISS-01',
    severity: 'Critical',
    category: 'Gameplay',
    title: 'Bubble >999 clamp silently destroys incoming excess jellies on send and merge',
    screens: 'Gameplay (High-garrison levels / double-click / Shift+click)',
    evidence:
      'Live L7 tests: 1200 double-click -> 1 bubble (999) + 1 left (1000 total, 200 net / 201 merge loss). 2500 double-click -> 1 bubble (999) + 502 left (1501 total, 999 destroyed). 2500 single click -> sends 999 instead of 1250 (251 shortfall). 2500 Shift+click -> sends 999 instead of 2500 (1501 shortfall). See screenshots 49 and 50.',
    rootCause:
      'src/game/simulation.ts:441 caps sendTroops amount = Math.min(Math.round(source.n * fraction), 999), and mergeOrSendRemaining (lines 485-505) clamps amount = Math.min(source.n, 999) then merges u.n = Math.min(u.n + amount, 999) while deducting the un-clamped amount from source.n. Inherited verbatim from AS3 class_51.as:241-309 and class_169.as:152-183.',
    fix:
      'Split dispatches exceeding MAX_BUBBLE_JELLIES (999) into multiple staggered packets (for example, 2500 -> [999, 999, 502] separated by 0.14s launch offsets) and merge only up to packet headroom (space = Math.max(0, 999 - u.n)) before spawning overflow packets for any remainder.',
    imgs: [
      { src: 'screenshots/49_overflow_1200_dblclick.png', cap: '49: 1200 jellies double-click drops total to 1000 (200 lost)' },
      { src: 'screenshots/50_overflow_2500_dblclick.png', cap: '50: 2500 jellies double-click drops total to 1500/1501 (999 lost, 502 stranded)' },
    ],
  },
  {
    id: 'ISS-02',
    severity: 'Critical',
    category: 'Tutorials',
    title: 'Skip Tutorial button jumps to top edge (y=0) on 9 viewports and overlaps LVL pill & L9 building',
    screens: 'L1, L2, L3, L5, L8, L9 Tutorial HUD',
    evidence:
      'Because --jg-tut-h is declared locally inside .jg-tutorial-strip, sibling .jg-tutorial-skip resolves bottom to 0/top=0 across 9 viewports >480px tall. On 390x844 it collides with LVL 1 pill (554.2 px^2) and LVL 9 pill (665.6 px^2). On 844x390 landscape L9 it drops to top=247px directly over building l9_b11 (3355.1 px^2 visual overlap, 1638 px^2 hitbox overlap).',
    rootCause:
      'src/ui/styles.css:1478 defines --jg-tut-h inside .jg-tutorial-strip rather than :root/.jg-hud, so sibling .jg-tutorial-skip at line 1527 cannot read var(--jg-tut-h).',
    fix:
      'Hoist --jg-tut-h onto .jg-hud (driven dynamically by ResizeObserver or hud.ts when strip height changes), and anchor .jg-tutorial-skip cleanly above the strip right edge (outside building coordinates) with safe clearance from top-right HUD pills.',
    imgs: [
      { src: 'screenshots/36_l8_lab_tutorial.png', cap: '36: Skip Tutorial floating at top=0px next to 1x/Restart/Pause' },
      { src: 'screenshots/vp/vp_phone_port_390x844_l9.png', cap: '390x844 L9: Skip Tutorial overlaps LVL 9 pill by 665.6 px^2' },
      { src: 'screenshots/vp/vp_phone_land_844x390_l9.png', cap: '844x390 L9: Skip Tutorial covers neutral barracks l9_b11' },
    ],
  },
  {
    id: 'ISS-03',
    severity: 'Critical',
    category: 'Tutorials',
    title: 'Tutorial callout bubble covers Lab Upgrade and Capture radial buttons and clips off-screen on mobile',
    screens: 'L1, L3, L8, L9 (Interactive radial + tutorial)',
    evidence:
      'In all 10 viewports on L9, .jg-tutorial-bubble collides with Upgrade/Capture radial buttons (948.3 px^2 on 1280x720, 1688 px^2 on 1920x1080, 4214 px^2 on 2560x1440, 2084.5 px^2 on 844x390). On L9 Capture (shot 45), the white bubble hides nearly the entire Capture button and its 50 cost badge. On 390x844 portrait, left=-23px clips "Upgrade" off-screen.',
    rootCause:
      'src/ui/hud.ts places .jg-tutorial-bubble at a fixed vertical offset above the building center without reserving radial menu clearance (btn radius + badge height) or clamping x inside [8px, vw - width - 8px].',
    fix:
      'Check if radial buttons are visible on the target building (adding extra upward clearance R + 32px or flipping below/sideways when radial is open) and clamp bubble left/top within viewport safe bounds, adjusting pointer arrow offset.',
    imgs: [
      { src: 'screenshots/42_l9_lab_radial_collision.png', cap: '42: Bubble covers L9 Upgrade radial arrow and freezes Freeze badge' },
      { src: 'screenshots/45_l9_capture_radial.png', cap: '45: Bubble completely obscures Capture button and cost 50 badge' },
      { src: 'screenshots/vp/vp_phone_port_390x844_l9.png', cap: '390x844: Bubble clipped at left=-23px and collides with Upgrade button' },
    ],
  },
  {
    id: 'ISS-04',
    severity: 'Critical',
    category: 'Responsive',
    title: 'Story intro stretches art up to +188.4%, renders only 1 quadrant on Card 0, and cannot be clicked through',
    screens: 'Story Sequence (Pre-game comic cards 0-4 + after comic)',
    evidence:
      'Card 0 uses background-size: contain on 753x565 story-before-1.png, showing only 1 small panel instead of full sequence. Cards 1-4 use 200% 200% on inset:0: horizontal stretch +33.4% at 1280x720, +77.9% at 2560x1080, +140.1% at 1600x500; vertical stretch +71.4% at 700x900 and +188.4% at 390x844. Card 1 repeats panel 1; cards auto-advance only on 2600ms timer (no tap/click); story-after.png is blurry 360x270.',
    rootCause:
      'src/ui/hud.ts:552-572 renders cards 1-4 inside an un-aspect-locked full-viewport container using 200% 200% background tiling, maps Card 0 to quadrant sheet story-before-1.png instead of individual panels, and omits click-to-advance handlers.',
    fix:
      'Render each story panel inside a centered 4:3 aspect-locked stage (aspect-ratio: 4 / 3; max-width: 100vw; max-height: 100vh) with black/themed stage frame, slice clean panel assets (no duplicate panel 1, upscaled/re-exported 800x600 story-after), and advance card on pointer click or Space/Enter.',
    imgs: [
      { src: 'screenshots/06_story_card0_before1.png', cap: '06: Card 0 renders tiny top-left corner from story-before-1.png' },
      { src: 'screenshots/vp/vp_ultrashort_1600x500_story1.png', cap: '1600x500: +140.1% horizontal stretch and right gutter bleed' },
      { src: 'screenshots/vp/vp_phone_port_390x844_story1.png', cap: '390x844: +188.4% vertical stretch turns panels tall and unreadable' },
      { src: 'screenshots/12_story_after.png', cap: '12: Low-res 360x270 story-after.png upscaled across 1280x720' },
    ],
  },
  {
    id: 'ISS-05',
    severity: 'Critical',
    category: 'Tutorials',
    title: 'Select-All button covers 72-79% of tutorial strip and buries tutorial text in landscape mobile',
    screens: 'L1-L8 Tutorial Strip (All viewports)',
    evidence:
      '.jg-all-btn overlaps .jg-tutorial-strip by 2436 px^2 (72.4%) on desktop, 2668 px^2 (79.3%) on 844x390 phone landscape, and 2852 px^2 (74.2%) on 390x844 portrait. On 844x390 (vp_phone_land_844x390_l1.png), the ALL button sits directly on top of "Send jellies", obscuring the start of the instruction.',
    rootCause:
      '.jg-all-btn is fixed at bottom: 18px; left: 18px while .jg-tutorial-strip spans left: 0 to right: 0 with bottom-aligned text and insufficient left padding on narrow/short viewports.',
    fix:
      'Offset .jg-all-btn above .jg-tutorial-strip when tutorial strip is visible (bottom: calc(var(--jg-tut-h) + 12px)) OR reserve explicit left padding (padding-left: calc(18px + 64px + 14px)) on .jg-tutorial-strip.',
    imgs: [
      { src: 'screenshots/17_l1_start_tutorial.png', cap: '17: ALL button cuts 72.4% into bottom-left corner of tutorial strip' },
      { src: 'screenshots/vp/vp_phone_land_844x390_l1.png', cap: '844x390: ALL button covers "Send jel..." text in L1 instruction' },
    ],
  },
  {
    id: 'ISS-06',
    severity: 'Critical',
    category: 'HUD & Modals',
    title: 'sandboxUnlock defaults to true on fresh boot, bypassing progression and unlocking all 75 levels and 17 hats',
    screens: 'Level Select, Hats Modal, Pause Skip Token economy',
    evidence:
      'Cold boot localStorage snapshot (playtest_telemetry.json titleScreen.initialSave) confirms sandboxUnlock: true. On first launch, Level Select shows all 75 levels unlocked (screenshot 14 shows Level 75 playable immediately) and Hats shows 0/17 locked (screenshot 04).',
    rootCause:
      'src/game/save.ts:76 sets sandboxUnlock: true in defaultSaveState() (presumably leftover dev/QA flag).',
    fix:
      'Set sandboxUnlock: false in defaultSaveState(), unlocking only Level 1 initially and gating subsequent levels on victory or Skip Level tokens (keeping any QA unlock behind an explicit URL query flag such as ?unlockAll=1 rather than inside the player Pause modal).',
    imgs: [
      { src: 'screenshots/13_level_select_page1.png', cap: '13: All 15 Page 1 levels unlocked on zero-playtime first boot' },
      { src: 'screenshots/14_level_select_page5_minimap.png', cap: '14: Page 5 levels 61-75 unlocked on first boot; low-contrast minimap' },
      { src: 'screenshots/04_title_hats.png', cap: '04: All 17 hats unlocked before playing a single level' },
    ],
  },
  {
    id: 'ISS-12',
    severity: 'Critical',
    category: 'HUD & Modals',
    title: 'Level Picker is a cramped dark-glass modal instead of Flash full-screen LevelScreen with real map hover preview & touch UX',
    screens: 'Level Select (All viewports)',
    evidence:
      'Current modal (724x358px centered card) wraps 15 levels 8+7 (desktop), 7+7+1 (700x900), and 4+4+4+3 (390x844) instead of Flash 5x3. Replaces Flash tilted polaroid real-map screenshot preview with a 207x98 abstract dot box where #666666 neutral / #000000 black dots vanish against #101736 navy. Lacks Easy/Normal/Hard labels, Flash current-level red flag marker (var_356 at class_32.as:77-83), Menu/Play footer, and touchscreen preview support (mouseover only at hud.ts:1407). Leaves "* STORY" pill visible in backdrop.',
    rootCause:
      'src/ui/hud.ts:1316-1431 and src/ui/styles.css replace Flash LevelScreen (class_32.as & DefineSprite_2466_LevelScreen__-PH) with a generic popup dialog and wire drawLevelPreview exclusively to mouseover/focusin.',
    fix:
      'Rebuild Level Picker as a dedicated full-screen page matching Flash recording styling (no GAMES1.COM, no More games): fixed 5x3 grid with stars and current-level red flag marker, Easy/Normal/Hard badges, Top Sound/Music tabs + Total score, Achievements & Hats buttons (with new ribbon), Menu/Play grass bar, pre-rendered 560x420 real map previews, plus a two-step tap-to-preview -> tap-to-play UX for touchscreens.',
    imgs: [
      { src: 'screenshots/13_level_select_page1.png', cap: 'Current Page 1: small modal, 8+7 wrap, tiny dot box, "* STORY" leak' },
      { src: 'reference/ref_rec_level_select_easy.png', cap: 'Flash Rec (Easy): 5x3 grid, 3-star tiles, real L7 map hover preview, Menu/Play bar' },
      { src: 'reference/ref_rec_level_select_hard.png', cap: 'Flash Rec (Hard): L61-75 grid, current-level red flag on tile 75, L75 map preview' },
      { src: 'screenshots/vp/vp_phone_port_390x844_levels.png', cap: 'Current 390x844: 4+4+4+3 wrap and broken two-line header' },
    ],
  },
  {
    id: 'ISS-20',
    severity: 'Critical',
    category: 'HUD & Modals',
    title: 'Level 45 & Level 75 Victory Splash (EndScreen), 16-icon Total Information panel, and follow-on Achievements flow are missing',
    screens: 'Level 45 & Level 75 Completion Sequence',
    evidence:
      'On first clear of L45 (King) or L75 (Hero), hud.ts:1690-1694 skips the Victory star rollup completely via endingOnNextVictory and opens a bare dark table ("The End!", hud.ts:1633-1686) in broken 11-glyph Calibri instead of Flash EndScreen (ref_endscreen_splash.png cheering jellies + 4s delayed slide-up 16-icon "Total information" comic card ref_endscreen_stats.png). After Closing, hud.ts:1683 returns straight to Level Select without showing Achievements afterward; replays skip EndScreen altogether (achievements.ts:68-72).',
    rootCause:
      'src/main.ts:114-117, src/game/achievements.ts:68-72, and src/ui/hud.ts:1633-1694 diverge from Flash (Main.as:59-76 / class_27.as:179-182 / class_25.as:42-66, which show Victory rollup -> EndScreen splash + Total information even on replays before returning to LevelScreen) AND lack the requested follow-on transition into Achievements right after EndScreen Close.',
    fix:
      'Play normal Victory rollup on L45/L75 clear -> transition into Flash "Victory!" splash (clickable after 1s or auto-dim at 3.5s) -> slide up illustrated 4x4 16-stat "Total information" panel (DefineSprite_198_EndScreen__-3M) -> open the 3x3 Achievements overlay right on Close (per user UX request) before returning to Level Picker.',
    imgs: [
      { src: 'reference/ref_endscreen_splash.png', cap: 'Flash EndScreen Part 1: Full-screen "Victory!" celebration splash (L45 & L75)' },
      { src: 'reference/ref_endscreen_stats.png', cap: 'Flash EndScreen Part 2: 4x4 illustrated "Total information" lifetime panel over Victory!' },
      { src: 'reference/ref_rec_achievements.png', cap: 'Requested UX Follow-on: Open 3x3 comic Achievements overlay right after EndScreen Close' },
    ],
  },
  {
    id: 'ISS-07',
    severity: 'High',
    category: 'Typography',
    title: 'JellyCalibriBold and JellyCalibriReg contain only 12 non-empty glyphs (digits and period), breaking all English text',
    screens: 'Tutorials, Achievements, End Screen, Portrait Guard, FPS Pill, Zzz/! building states',
    evidence:
      'SWF DefineFont3 ids 635 and 2491 contain code_table ".0123456789" (11 chars + 0..3 empty slots). Every CSS rule assigning JellyCalibriBold/Reg to prose (tutorials, .jg-ach-req, .jg-ending-row, .jg-pg-card p) renders letters in system-ui while numbers switch fonts mid-sentence. Even worldRenderer Zzz/! at lines 454/840 lack glyphs.',
    rootCause:
      'scripts/prepare_assets.py extracted SWF subset fonts rather than full fonts, and 588_Komika Display.ttf (all 64 original Flash tutorial text tags) was never exported to public/assets/fonts/. index.html:86 also sets font-synthesis: none, suppressing italics on tutorial copy.',
    fix:
      'Export /home/user/jellygo/decompiled/fonts/588_Komika Display.ttf to public/assets/fonts/KomikaDisplayTutorial.ttf for tutorial text/bubbles, use KomikaDisplay (94 mapped printable ASCII glyphs) or a full Latin sans webfont for non-numeric copy, and remove font-synthesis: none for synthetic oblique tutorial copy.',
    imgs: [
      { src: 'screenshots/28_l3_upgrade_tutorial.png', cap: '28: Upright system-ui tutorial text vs oblique Komika Display reference' },
      { src: 'reference/ref_l3_upgrade_info.png', cap: 'Flash L3 ref: crisp oblique comic tutorial font with photo cards and callouts' },
    ],
  },
  {
    id: 'ISS-08',
    severity: 'High',
    category: 'Typography',
    title: 'HUD, Info card, Radial badges, Power bar, and Hats text use fixed px sizes instead of scaling with viewport/world size',
    screens: 'All gameplay & modal screens (especially 2560x1440 QHD and 390x844 mobile)',
    evidence:
      'At 2560x1440 (worldScale=2.4x), Info card caps at 1.0x (114x63px, 11px numbers), radial buttons freeze at 58x58px with 11px cost badges, LVL pill freezes at 16px, and power bar caps at 440px (17.2% width) with 11px text. Conversely on 390x844, .jg-power-bar shrinks to 6.09px high while its 11px label overflows vertically. Hats requirement labels are fixed at 8.5px.',
    rootCause:
      'src/ui/styles.css hardcodes fixed px sizes and src/ui/hud.ts:936 clamps cardScale = Math.max(0.8, Math.min(1, this.renderer.worldScale)).',
    fix:
      'Compute a unified CSS variable --jg-ui-scale: clamp(0.75, calc(var(--world-scale, 1) * 0.92), 2.0) and express HUD pills, radial buttons/badges, Info_mc card dimensions, power bar, and modal typography as rem/calc(px * var(--jg-ui-scale)) with >=11px readability floors.',
    imgs: [
      { src: 'screenshots/vp/vp_qhd_2560x1440_l9.png', cap: '2560x1440: Tiny 114x63px Info card, 58px radials, and 16px LVL pill at 2.4x worldScale' },
      { src: 'screenshots/vp/vp_phone_port_390x844_l1.png', cap: '390x844: Power bar squashed to 6.09px height behind 11px numbers' },
      { src: 'screenshots/04_title_hats.png', cap: '04: Hats requirement text uses 8.5px fixed font' },
    ],
  },
  {
    id: 'ISS-09',
    severity: 'High',
    category: 'HUD & Modals',
    title: 'Info_mc stat digits shift upward inside boxes (-3.7 to -6.2px) and card overlaps yellow selection ring',
    screens: 'All gameplay levels (Building hover / selection / radial preview)',
    evidence:
      'Telemetry across viewports confirms .prod/.cap/.def/.spd 11px numbers are shifted upward by -3.65 to -6.25px relative to their SVG dark-pill centers. When selected on L1, L3, L8, and L9 (shots 19, 29, 37, 41, 45), the bottom arc of the yellow selection ring cuts straight through the top two Info_mc stat cells (production and capacity).',
    rootCause:
      'src/ui/styles.css sets top: 10.5% / 56.5% instead of flexbox/grid centering over the 2x2 cells, and hud.ts INFO_CARD_TOP_UNITS = 26 sits inside the building selection ring radius.',
    fix:
      'Replace SVG percentage text hacks with a CSS 2x2 grid aligned to Info_mc pill centers (display: flex; align-items: center; justify-content: flex-end), bump INFO_CARD_TOP_UNITS or add +10 world units when the building is selected, and scale cardScale smoothly above 1.0.',
    imgs: [
      { src: 'screenshots/18_l1_hover_infocard.png', cap: '18: Numbers sit near top edge of dark cells; card slightly off center' },
      { src: 'screenshots/45_l9_capture_radial.png', cap: '45: Yellow selection ring slices through capacity value 150 inside Info_mc' },
      { src: 'reference/ref_l3_upgrade_info.png', cap: 'Flash ref: Info_mc clears building rim with centered 4-stat alignment' },
    ],
  },
  {
    id: 'ISS-10',
    severity: 'High',
    category: 'HUD & Modals',
    title: 'Disabled Upgrade button (cost 10000) leaks onto L1, L2, and L8 radials and bottom-right UP thumb covers Professor',
    screens: 'L1, L2, L8, L3 (and any level with upgradeBlocked / max-level building)',
    evidence:
      'Screenshots 19 (L1), 26 (L2), 37 (L8) display an unclickable Upgrade icon with badge "10000" both in the radial menu AND as a bottom-right .jg-thumb-circle thumb sitting directly on top of the Professor mascot body.',
    rootCause:
      'src/game/simulation.ts:261-264 uses sentinel cost 10000 when a building upgrade is disallowed on L1/L2/L8. src/ui/hud.ts checks sim.upgradeExists(b) (line 1063 / 1226) which returns true even when getUpgradeCost returns >=10000, rendering a fake 10000 button.',
    fix:
      'Filter upgrade button rendering in hud.ts on cost < 10000 (or add sim.isUpgradeUnlockedOnLevel(b)), and dock bottom-right mobile action thumbs clear of the tutorial Professor mascot.',
    imgs: [
      { src: 'screenshots/19_l1_selected_radial.png', cap: '19: Disabled 10000 upgrade button leaks on L1 radial and over Professor' },
      { src: 'screenshots/37_l8_lab_radial.png', cap: '37: L8 Lab displays fake 10000 upgrade radial + bottom-right 10000 thumb over Professor' },
    ],
  },
  {
    id: 'ISS-11',
    severity: 'High',
    category: 'HUD & Modals',
    title: 'Pause menu diverges completely from Flash structure, squashes Skip Level to 18-20.5px, and exposes dead Quality & dev rows',
    screens: 'Pause Modal & HUD Pause/Restart Controls (All viewports)',
    evidence:
      'Note: the crisp white comic frame is intentional Flash styling (ref_rec_pause_collapsed.png). The real defects are structural divergence and cramming: 4 stacked rows squeeze Skip Level to 20.52px (18.44px on 844x390 landscape, 11.78px text); includes an unnecessary Quality (Low/Med/High) selector with no real quality knobs, a duplicate Restart button, and a dev "UNLOCK ALL ON" toggle; omits the Flash sliding "options" drawer for Music/Sound; and renders an inline gear SVG at hud.ts:223-231 instead of using existing ./assets/ui/btn_pause.svg and ./assets/ui/btn_quick_restart.svg.',
    rootCause:
      'src/ui/hud.ts:1503-1588 and src/ui/styles.css:738-885 cram 7 custom rows into 3-slot pause_panel.svg instead of implementing DefineSprite_1438_PauseMenu_mc__-9S + DefineSprite_1424_Options_mc__-Dv sliding drawer.',
    fix:
      'Match Flash Pause structure cleanly: white-framed purple panel with Resume, Next level / Skip level x N, Achievements, Quit (omitting More games, duplicate Restart, UNLOCK ALL, and Quality Low/Med/High), plus the hanging pink "options" pull-tab sliding down Music + Sound toggles and "close x". Keep Quick Restart on the HUD and wire btn_pause.svg / btn_quick_restart.svg.',
    imgs: [
      { src: 'screenshots/20_l1_pause_menu.png', cap: 'Current Pause: crammed Quality/Audio/Unlock rows, 20.5px Skip Level' },
      { src: 'reference/ref_rec_pause_collapsed.png', cap: 'Flash Rec (Collapsed): Clean 5-row menu + hanging "options" pull-tab + HUD circles' },
      { src: 'reference/ref_rec_pause_options.png', cap: 'Flash Rec (Options): Sliding drawer (keep Music + Sound only; remove Quality)' },
      { src: 'screenshots/vp/vp_phone_land_844x390_pause.png', cap: 'Current 844x390 Pause: Skip Level compressed to 18.44px' },
    ],
  },
  {
    id: 'ISS-13',
    severity: 'High',
    category: 'Tutorials',
    title: 'setTutorialBubble hides prompt text on null-highlight steps (L2 select-all, L9, L10) and L4 has an empty silent upgrade step',
    screens: 'L2 (select-all), L4 (upgrade-glow), L9 (complete-level), L10',
    evidence:
      'Live telemetry l2.selectAllStep has tut.bubbleText="select all your buildings" while highlightId=null, yet .jg-tutorial-bubble stays display:none holding stale DOM text "click to capture". L4 screenshot 31 shows the yellow highlight ring on l4_b2 (highlight="first-upgradable-blue") with zero tutorial strip, zero bubble text, and zero Professor because L4 defines textMouse:"" and stripMouse:[]. L1/L3/L5/L8 also omit Flash polaroid photos, Upgrade Lv1-5 banner, and fort range callout badges.',
    rootCause:
      'src/ui/hud.ts:808-813 returns early hiding .jg-tutorial-bubble whenever target is null without clearing/updating text; src/data/tutorials.json:133-147 defines L4 "upgrade-glow" with empty textMouse:"" and stripMouse:[] (matching AS3 class_118.as:150-173 highlight-only reminder) and omits Flash visual inlay cards/callout chips.',
    fix:
      'Anchor null-target bubble hints at a clean top-center stage banner (updating textContent before positioning), show a brief non-blocking L4 tip pill ("Upgrade when ready to boost cap & rate") or explicit Professor intro, and render the Flash comic photo cards and stat callout pills.',
    imgs: [
      { src: 'screenshots/25_l2_select_all_missing_bubble.png', cap: '25: L2 select-all hides prompt despite active bubbleText' },
      { src: 'screenshots/31_l4_silent_tutorial.png', cap: '31: L4 highlights l4_b2 silently with empty text/strip' },
      { src: 'reference/ref_l5_fort.png', cap: 'Flash L5 ref: Includes photo cards, "Strong Defense" inset, and range/stat callouts' },
    ],
  },
  {
    id: 'ISS-14',
    severity: 'High',
    category: 'HUD & Modals',
    title: 'Start Page has black letterbox margins, GAMES1.COM & dead More games buttons, top-right Hats intrusion, <44px audio icons, and nested Credits borders',
    screens: 'Start Screen & Credits Modal (All viewports)',
    evidence:
      'Start Page renders menu-screen.jpg inside black margins on wide/tall viewports, retains third-party "GAMES1.COM" logo and dead "More games" wooden sign (click leaves screen=title), adds an unscaled 69.4x36px "Hats" pill top-right (<44px across 10/10 viewports) that does not belong on Title, and shrinks SFX/Music icons below 44px on 7/10 viewports (down to 11.3x12.0px on 390x844). Credits (shot 03) nests a second black border and omits the user credit URL (https://ashcx.github.io).',
    rootCause:
      'Direct uncropped export of Flash sponsor/portal assets combined with injecting Hats onto Title and nesting SVG/HTML panel borders in Credits.',
    fix:
      'Keep full-bleed Start scene (matching Flash recording golden hover on START) while stripping GAMES1.COM, dead More games, top-right Hats button, and black stage borders; enlarge Sound/Music icons to >=44x44px; rebuild Credits as one clean comic frame crediting the original game plus clickable https://ashcx.github.io.',
    imgs: [
      { src: 'screenshots/02_title_screen.png', cap: '02: Black margins, GAMES1.COM, dead More games, and top-right Hats pill' },
      { src: 'reference/ref_rec_start.png', cap: 'Flash Rec Start: Full-bleed sky/art, bright golden START hover, no Hats clutter' },
      { src: 'screenshots/03_title_credits.png', cap: '03: Nested black border inside Credits panel; needs ashcx.github.io link' },
      { src: 'screenshots/vp/vp_phone_port_390x844_title.png', cap: '390x844: Compressed center card with 11.3x12.0px audio targets' },
    ],
  },
  {
    id: 'ISS-22',
    severity: 'High',
    category: 'Assets & Parity',
    title: 'Building speech bubbles and status cues replaced by plain fallback "!" and "Zzz" text on the top-right',
    screens: 'All Gameplay Levels (Buildings in sleep, help, idle, and Level 45/75 Pirate Boss)',
    evidence:
      'Screenshot 45_l9_capture_radial.png exposes three simultaneous regressions: (1) top-left neutral 10 shows rigid blue sans-serif "Zzz" on its top-right with wide-open eyes instead of Flash closed eyes + top-left drifting stylized Zzz (ref_cue_video_sleep.png); (2) bottom-left neutral 1 under attack shows a blinking red "!" instead of Flash 90-frame white comic "Help!" bubble + wide panicked eyes (ref_cue_video_help.png); (3) the center frozen ice-encased 50 fort erroneously shows "Zzz". In addition, Pirate Boss (L45/L75) plays boss_idle.mp3 with zero "ARRRRRRR!" comic bubble (ref_cue_video_arrr.png), building_help1/2.mp3 never play, and non-boss buildings lack 40-frame idle eye-glance animations.',
    rootCause:
      'src/render/worldRenderer.ts:450-462,740-747,829-853 renders plain Pixi.Text ("!" 26px #ff5252 / "Zzz" 17px #bcd8ff) at hardcoded (30*scale, -40*scale) using JellyCalibriBold (which lacks !, Z, z glyphs, falling back to system-ui). Both cueHelp (835) and cueSleep (836) omit !b.frozen even though simulation.ts:523-524 converts frozen buildings to neutral (vs class_125.as:340,652-660). Help re-evaluates hostileMax every frame instead of Flash one-shot 90f trigger on launch (class_128.as:155-163) and strictly-greater priority machine (class_113.as:26-36, class_125.as:290-335). audio.ts:35-36 preloads building_help1/2.mp3 without ever calling them, worldRenderer.ts ignores boss_idle events emitted by ai.ts:1008,1018, and worldRenderer.ts:223 ties buildingCuesEnabled to removed Quality=low.',
    fix:
      'Replicate Flash 1-to-1 per Section 4F and Fix G: export DefineSprite 1635 (60f Zzz, 1-frame wrapper #1634 / shape #1633), 1645 (90f Help! bubble #1642/#1641 + text #1644/#1643), 2201 (90f Boss ARRRRRRR! bubble #2198/#2197 flipped with sx=-1.1389 + text #2200/#2199), non-boss 40f eye clips (1653/1883..2024/2094..2175), and _sleep/_help face frames; wire the 13-state strictly-greater priority machine (class_113.as), per-building offsets & scale tweens from building_cue_data.json, !b.frozen guard, fort shoot() wake-up, building_help1/2 SFX dispatch, and boss_idle -> ARRRRRRR! playback.',
    imgs: [
      { src: 'screenshots/45_l9_capture_radial.png', cap: 'Current Port L9: Top-right Zzz on open-eyed & frozen buildings, blinking red "!" under attack' },
      { src: 'reference/ref_cue_video_help.png', cap: 'Flash Gameplay: Top-right white comic "Help!" bubble + wide panicked eyes on incoming attack' },
      { src: 'reference/ref_cue_video_sleep.png', cap: 'Flash Gameplay: Closed sleeping eyes + stylized drifting Zzz on top-left' },
      { src: 'reference/ref_cue_video_arrr.png', cap: 'Flash Gameplay L75: Pirate Boss top-left wide "ARRRRRRR!" comic bubble' },
    ],
  },
  {
    id: 'ISS-15',
    severity: 'Medium',
    category: 'Typography',
    title: 'Boot loading screen suffers Flash of Invisible Text (FOIT) and uses unscaled 240x14px track (Flash Play/sponsor cutscenes not needed)',
    screens: 'Boot Preloader (index.html #jg-boot-loading)',
    evidence:
      'Screenshot 01_boot_loading_foit.png shows invisible "Jelly Go!" title and "0%" until KomikaDisplay downloads (komikaStatus="unloaded") vs 01b_boot_loading_loaded.png. Track stays static 240x14px and title 28px across 390px phones through 2560x1440 QHD displays. Note: Flash Preloader "Play" ad screen and GAMES1.COM splash cutscene are intentionally unnecessary in the web port.',
    rootCause:
      'index.html:24,31,38 sets font-display: block on all @font-face rules, and #jg-boot-loading CSS uses static 28px/14px/240px values without clamp().',
    fix:
      'Switch @font-face to font-display: swap so fallback text paints cleanly on frame 0, scale boot title and progress track proportionally with clamp(), and omit the Flash Play/sponsor preloader cutscenes cleanly.',
    imgs: [
      { src: 'screenshots/01_boot_loading_foit.png', cap: '01 FOIT: Blank black screen + empty track before KomikaDisplay finishes loading' },
      { src: 'screenshots/01b_boot_loading_loaded.png', cap: '01b Loaded: Fixed 28px title and 240x14px track after font download' },
    ],
  },
  {
    id: 'ISS-16',
    severity: 'Medium',
    category: 'Assets & Parity',
    title: 'Defeat modal leaves dead blank space and mismatched buttons; Victory layout diverges cleanly from Flash symmetry',
    screens: 'Victory Modal, Defeat Modal',
    evidence:
      'Note: crisp white comic frames match Flash panel styling (ref_victory.png, ref_rec_pause_collapsed.png). However, Defeat modal (290x362px, shot 48) reserves blank purple void below Quit when Skip Level is hidden and offsets Restart icon asymmetrically next to Quit. On Victory (shot 47), level score numbers sit slightly off baseline relative to the gold stars and Replay replaces More games.',
    rootCause:
      'hud.ts:1825-1837 and styles.css fix Defeat card height to fit Skip Level unconditionally and keep unaligned score/button spacing inside victory_panel.svg.',
    fix:
      'Keep Replay alongside Hats / PLAY NEXT / Quit in Victory with crisp balanced 2x2 button sizing and aligned level-score/star baselines; size Defeat modal dynamically to its active buttons (2 buttons when unskippable, 3 when Skip Token applies) using centered Flash button artwork.',
    imgs: [
      { src: 'screenshots/47_l9_victory.png', cap: '47: L9 Victory card vs Flash ref_victory.png button/baseline proportions' },
      { src: 'reference/ref_victory.png', cap: 'Flash Victory ref: Balanced counters, centered score/stars, Hats new-ribbon badge' },
      { src: 'screenshots/48_defeat_modal.png', cap: '48: Tall Defeat card with empty lower purple void when Skip is absent' },
    ],
  },
  {
    id: 'ISS-17',
    severity: 'Medium',
    category: 'Responsive',
    title: 'Phone portrait (390x844) worldScale drops to 0.4875x with huge top/bottom letterbox void and off-edge bubbles',
    screens: 'Portrait Mobile 390x844 (Gameplay & Portrait Guard)',
    evidence:
      'vp_phone_port_390x844_portrait_guard.png renders an English portrait warning before dismissal, then runs gameplay at worldScale 0.4875x inside a small middle band, leaving ~200px blank dark void above and below the 4:3 arena while Skip Tutorial collides with LVL pill and L9 tutorial bubble overflows x=-23px.',
    rootCause:
      'Uniform fit-contain scaling of 800x600 world onto 390x844 yields min(390/800, 844/600)=0.4875, without tightening HUD padding or expanding safe background water gradient vertically.',
    fix:
      'Extend water/bubble canvas background across the full portrait viewport height so top/bottom voids blend continuously instead of leaving black letterbox bars, shrink top HUD horizontal widths cleanly on <480px widths so Skip Tutorial never collides with LVL pill, and horizontally clamp bubbles.',
    imgs: [
      { src: 'screenshots/vp/vp_phone_port_390x844_portrait_guard.png', cap: '390x844: Initial portrait recommendation modal' },
      { src: 'screenshots/vp/vp_phone_port_390x844_l1.png', cap: '390x844 L1: Black letterbox bands and Skip Tutorial overlapping LVL 1' },
    ],
  },
  {
    id: 'ISS-18',
    severity: 'Medium',
    category: 'Gameplay',
    title: 'Moving >999 bubble digits press tightly against bubble rim and Restart dialog uses generic browser-style box',
    screens: 'High-count bubble flight (shots 49/50) & Restart Confirmation (shot 21)',
    evidence:
      'In shots 49 and 50, 3-digit "999" text in worldRenderer.ts spans nearly the full width of the blue jelly bubble. In shot 21, clicking HUD Restart shows a plain flat confirmation dialog whose Yes/No buttons mismatch the comic purple Jelly Go modal style.',
    rootCause:
      'Bubble scale clamps visually while font size stays proportional; Restart confirmation modal uses minimal flat CSS styling.',
    fix:
      'Once >999 splits into <=999 bubbles (<=3 digits), keep font scale <= 0.78 of bubble radius with crisp 2px outline; style Restart confirmation with matching comic panel header and pill buttons.',
    imgs: [
      { src: 'screenshots/21_l1_restart_confirm.png', cap: '21: Generic Restart confirmation dialog vs Flash comic styling' },
    ],
  },
  {
    id: 'ISS-19',
    severity: 'Medium',
    category: 'HUD & Modals',
    title: 'Hats grid (7+7+3, 8.5px copy) and plain Achievements cards diverge cleanly from Flash Filmstrip Carousel and 3x3 Comic Grid',
    screens: 'Hats Modal (shot 04), Achievements Modal (shots 15-16)',
    evidence:
      'Hats modal packs 17 small buttons in a generic 7+7+3 grid with tiny 8.5px requirement text instead of the Flash polaroid filmstrip carousel (ref_rec_hats_carousel.png) with center featured jelly, red star equipped ribbon, swipeable strip, readable unlock copy, SELECT, and Close. Achievements replaces Flash custom 3x3 comic illustrations (ref_rec_achievements.png) with identical generic vector stars and clipped system-ui fallback copy.',
    rootCause:
      'hud.ts:712-772 and 1449-1501 render plain HTML flex/grid lists instead of DefineSprite_372_HatsMenu_mc__-4U and DefineSprite_1518_AchievementsMenu_mc__-JF (sprites already exist in decompiled/sprites_svg/).',
    fix:
      'Rebuild Hats as a swipe/arrow filmstrip carousel centered on a tilted polaroid preview (removing the GAMES1.COM corner logo), and export/wire the 18 comic achievement tiles into a 3x3 two-page comic grid with readable >=13px Komika text.',
    imgs: [
      { src: 'screenshots/04_title_hats.png', cap: 'Current Hats: Cramped 7+7+3 grid with 8.5px text' },
      { src: 'reference/ref_rec_hats_carousel.png', cap: 'Flash Rec Hats: Polaroid center preview + filmstrip + clear requirement text' },
      { src: 'screenshots/15_achievements_p1.png', cap: 'Current Achievements: Generic identical star icons & fallback prose' },
      { src: 'reference/ref_rec_achievements.png', cap: 'Flash Rec Achievements: 3x3 illustrated comic cards + Page 1 controls' },
    ],
  },
  {
    id: 'ISS-21',
    severity: 'Medium',
    category: 'Assets & Parity',
    title: 'Player hats render across all 15 building types, but both Flash and the web port strip hats during tutorial levels',
    screens: 'Tutorial Levels (L1-L5, L8-L10) vs Normal Gameplay',
    evidence:
      'Verified across all 15 DefineSprite_2204_Building_mc frames in Flash: house_l0, barracks_l0..l4, fort_l0..l4, lab_l0..l2, and boss_l0 all mount id="hats". While class_30.as:93 sets player.hat = stats.hat, Flash tutorial controller class_118.as:80-84,529-535 explicitly clears player hats (param1.hat = "") on L1-L5 and L8-L10. Web renderer worldRenderer.ts:798-814 supports hats on all 15 building sprites, and tutorialController.ts:73 + main.ts:255 mirror Flash tutorial suppression.',
    rootCause:
      'Both original AS3 (class_118.as:80-84,529-535) and web port (src/ui/tutorialController.ts:73 and src/main.ts:255) strip playerHat during tutorial levels instead of letting equipped hats display on all 75 levels.',
    fix:
      'Recommended UX improvement over Flash: remove the tutorial hat suppression in tutorialController.ts:73 and main.ts:255 so equipped hats render on all blue player buildings across all 75 levels (keeping suppression only on the passive "story" cutscene demo).',
    imgs: [
      { src: 'reference/ref_rec_pause_collapsed.png', cap: 'Flash Rec L75: Blue lvl-4 Barracks wearing equipped Viking hat (enemies wear Pirate)' },
      { src: 'screenshots/17_l1_start_tutorial.png', cap: 'Current L1: Equipped player hat suppressed during tutorial (matching Flash class_118.as)' },
    ],
  },
];

const sevCounts = {
  Critical: ISSUES.filter((i) => i.severity === 'Critical').length,
  High: ISSUES.filter((i) => i.severity === 'High').length,
  Medium: ISSUES.filter((i) => i.severity === 'Medium').length,
  Low: ISSUES.filter((i) => i.severity === 'Low').length,
};

const walkthroughStages = [
  {
    step: '01. Cold Boot Preloader',
    status: 'Broken UI / FOIT (Flash Play/Ads Cut)',
    summary:
      'Fresh localStorage load reveals invisible title and percentage text (FOIT) until KomikaDisplay finishes downloading (font-display: block), then shows an unscaled 240x14px dark track centered in empty black space. Flash Preloader "Play" box and GAMES1.COM splash cutscene are intentionally unnecessary for web.',
    telemetry: `Title font: ${pt.bootScreen.titleRect.fontSize} ${pt.bootScreen.titleRect.fontFamily} | Track: ${pt.bootScreen.trackRect.width}x${pt.bootScreen.trackRect.height}px | FOIT komikaStatus="${pt.bootScreenFoit.komikaStatus}"`,
    imgs: [
      { src: 'screenshots/01_boot_loading_foit.png', cap: 'FOIT capture: blank title and 0% invisible' },
      { src: 'screenshots/01b_boot_loading_loaded.png', cap: 'After font load: fixed 28px title & 240px bar' },
    ],
  },
  {
    step: '02. Title Screen, Credits, Hats, Audio',
    status: 'Needs Cleanup & Full-Bleed Fix',
    summary:
      'Shows full-color menu art inside black letterbox bars with unwanted GAMES1.COM logo, dead "More games" sign, and intruding top-right Hats pill (Flash omits Hats on Start). Credits nests two black borders and needs user credit link (https://ashcx.github.io); initial save unlocks all 17 hats at boot.',
    telemetry: `Initial sandboxUnlock=${pt.titleScreen.initialSave.sandboxUnlock} | Hats locked=${pt.titleScreen.hatsModal.lockedCount}/${pt.titleScreen.hatsModal.totalHats} | SFX/Music=${fmt(pt.titleScreen.sfxBtn.w)}x${fmt(pt.titleScreen.sfxBtn.h)}px`,
    imgs: [
      { src: 'screenshots/02_title_screen.png', cap: 'Current Title: black margins, GAMES1.COM, dead More games, top-right Hats' },
      { src: 'reference/ref_rec_start.png', cap: 'Flash Rec Start: Full-bleed edge-to-edge art & golden START hover' },
      { src: 'screenshots/03_title_credits.png', cap: 'Current Credits: double black border; add ashcx.github.io link' },
      { src: 'screenshots/05_title_audio_muted.png', cap: 'Current SFX & Music mute toggle state' },
    ],
  },
  {
    step: '03. Story Intro & Outro Sequence',
    status: 'Severe Stretch / Flow Bug',
    summary:
      'Card 0 draws story-before-1.png tiny centered; Card 1 duplicates panel 1 via 200% 200% scaling (stretching up to +188.4% in portrait and +140.1% in ultrashort). Cannot advance cards by clicking; after-story image is blurry 360x270.',
    telemetry: `Cards verified: ${pt.storySequence.length} phases (card0..card4, demo t=${fmt(pt.storySequence[5]?.flow?.elapsed)}s, after t=${fmt(pt.storySequence[6]?.flow?.elapsed)}s)`,
    imgs: [
      { src: 'screenshots/06_story_card0_before1.png', cap: 'Card 0: story-before-1.png quadrant layout broken' },
      { src: 'screenshots/07_story_card1_panel1_dup.png', cap: 'Card 1: duplicates panel 1 at 200% 200% +33.4% stretch' },
      { src: 'screenshots/08_story_card2.png', cap: 'Card 2: stretched wide on 1280x720' },
      { src: 'screenshots/12_story_after.png', cap: 'After story: blurry 360x270 image upscaled' },
    ],
  },
  {
    step: '04. Level Select & Achievements',
    status: 'Critical Divergence from Flash',
    summary:
      'All 75 levels open immediately (sandboxUnlock: true). Tiny popup wraps 8+7 with dark dots instead of Flash full-screen LevelScreen (5x3 grid, Easy/Normal/Hard labels, current-level red flag marker, real tilted 4:3 map hover preview, Menu/Play bar, Achievements & Hats). Backdrop leaks "* STORY" pill.',
    telemetry: `Grid: ${pt.levelSelect.rows} rows (${pt.levelSelect.cardsPerRow.join('+')}) | Minimap: ${fmt(pt.levelSelect.minimapRect.width)}x${fmt(pt.levelSelect.minimapRect.height)}px | Unlocked p1=${pt.levelSelect.unlockedCards}/15`,
    imgs: [
      { src: 'screenshots/13_level_select_page1.png', cap: 'Current Page 1: small modal, 8+7 wrap, tiny dot box, "* STORY" leak' },
      { src: 'reference/ref_rec_level_select_easy.png', cap: 'Flash Rec LevelScreen: Full-screen 5x3 grid + real L7 hover preview' },
      { src: 'screenshots/15_achievements_p1.png', cap: 'Current Achievements: generic stars & broken font fallback' },
      { src: 'reference/ref_rec_achievements.png', cap: 'Flash Rec Achievements: 3x3 custom comic icons' },
    ],
  },
  {
    step: '05. Level 1, Pause Menu, Restart, Victory',
    status: 'HUD & Pause Structure Divergence',
    summary:
      'L1 strips player hats during tutorials (ISS-21) and renders upright system-ui strip text. Selecting building shows fake 10000 upgrade button over Professor. Pause squashes Skip Level to 20.5px and adds unwanted Quality/Restart/Unlock All instead of Flash sliding Audio Options drawer.',
    telemetry: `Skip Tutorial y=0 | Pause Skip=${pt.levels.l1.pauseCard.items['.jg-p-skip-btn'].h}px | Victory L1: left=${pt.levels.l1.victory.left}, score=${pt.levels.l1.victory.score}, time=${pt.levels.l1.victory.time}`,
    imgs: [
      { src: 'screenshots/17_l1_start_tutorial.png', cap: 'L1 start: ALL overlaps strip; Skip at y=0; hats stripped' },
      { src: 'reference/ref_l1_tutorial.png', cap: 'Flash L1 ref: comic photo cards & callout arrow' },
      { src: 'screenshots/20_l1_pause_menu.png', cap: 'Current Pause: squashed rows, Quality/Unlock clutter' },
      { src: 'reference/ref_rec_pause_collapsed.png', cap: 'Flash Rec Pause: clean 5-link menu + options pull-tab' },
      { src: 'reference/ref_rec_pause_options.png', cap: 'Flash Rec Options: sliding drawer (keep Music + Sound only)' },
      { src: 'screenshots/23_l1_victory.png', cap: 'L1 Victory modal' },
    ],
  },
  {
    step: '06. Level 2 (Multi-building) & Level 3 (Upgrades)',
    status: 'Missing Bubble & Info Overlap',
    summary:
      'L2 select-all step has bubbleText="select all your buildings" with highlight=null, but hud.ts returns early leaving .jg-tutorial-bubble hidden with stale text "click to capture". L3 upgrade radial works functionally (+stat preview), while capacity overflow copy lives in L3 strip 2; bottom-right cost-5 thumb covers Professor and lacks Flash Lv1-5 banner.',
    telemetry: `L2 selectAllStep tut.bubbleText="${pt.levels.l2.selectAllStep.tut.bubbleText}" / DOM visible=${pt.levels.l2.selectAllStep.hud.tutBubble.visible} | L3 worldScale=${pt.levels.l3.upgradePreview.worldScale}`,
    imgs: [
      { src: 'screenshots/25_l2_select_all_missing_bubble.png', cap: 'L2 select-all: bubble hidden despite active prompt' },
      { src: 'screenshots/29_l3_upgrade_radial_preview.png', cap: 'L3 upgrade preview + cost-5 button on Professor' },
      { src: 'reference/ref_l3_upgrade_info.png', cap: 'Flash L3 ref: Level 1-5 graphic + photo cards + callouts' },
    ],
  },
  {
    step: '07. Level 4 (Upgrades Nudge) & Level 5 (Forts)',
    status: 'Silent Step & Missing Callouts',
    summary:
      'L4 opens with highlight="first-upgradable-blue" (yellow ring on l4_b2), stripMouse: [], and textMouse: "", giving new players zero explanation on why it glows (matching AS3 highlight-only nudge). L5 Fort fires at passing wave accurately and clears victory cleanly, missing Flash Strong Defense photo card & callouts.',
    telemetry: `L4 start stepId=${pt.levels.l4.start.tut.stepId}, highlightId=${pt.levels.l4.start.tut.highlightId}, tutStrip visible=${pt.levels.l4.start.hud.tutStrip.visible} | L5 Fort range=159 world units`,
    imgs: [
      { src: 'screenshots/31_l4_silent_tutorial.png', cap: 'L4: silent empty tutorial on level start' },
      { src: 'screenshots/32_l5_fort_tutorial.png', cap: 'L5: fort hover card cleanly triggers, lacks callout chips' },
      { src: 'reference/ref_l5_fort.png', cap: 'Flash L5 ref: Strong Defense card + range/stat pills' },
      { src: 'screenshots/33_l5_fort_combat.png', cap: 'L5: fort firing defense stream verified in combat' },
    ],
  },
  {
    step: '08. Levels 6 & 7 (3-Way & Central Fort Arena)',
    status: 'Gameplay Smooth / >999 Risk',
    summary:
      'Core combat AI and multi-faction dynamics across L6 (3-faction barracks/forts) and L7 (symmetric barracks around central neutral fort) play cleanly when fortified/captured steadily. L7 hosts the easiest high-garrison >999 reproduction.',
    telemetry: `L6 & L7 both cleared to victory on uninterrupted run; L7 garrison overflow verified up to 2500`,
    imgs: [
      { src: 'screenshots/34_l6_gameplay.png', cap: 'L6: 3-faction combat with fort hovering' },
      { src: 'screenshots/35_l7_gameplay.png', cap: 'L7: multi-front arena around central neutral fort' },
    ],
  },
  {
    step: '09. Level 8, Level 9 & L45 / L75 EndScreen Parity Gap',
    status: 'Severe Collision & Missing EndScreen',
    summary:
      'Lab Freeze, Infect, and Capture mechanics execute correctly in simulation and unlock victory on L8 and L9. Visually, L8 exposes a fake 10000 Upgrade radial, and L9 tutorial bubble buries Upgrade (shot 42) and Capture (shot 45) while selection ring cuts Info_mc text. Beyond L9, campaign milestones L45/L75 are missing Flash "Victory!" splash + 16-icon "Total information" EndScreen + follow-on Achievements modal (ISS-20).',
    telemetry: `L9 hoverInfoCard Info_mc=${fmt(pt.levels.l9.maxLabRadial.hud.infoCard.w)}x${fmt(pt.levels.l9.maxLabRadial.hud.infoCard.h)}px | Bubble vs Capture radial overlap across 10 viewports`,
    imgs: [
      { src: 'screenshots/37_l8_lab_radial.png', cap: 'L8: fake 10000 Upgrade + bottom thumb on Professor' },
      { src: 'screenshots/45_l9_capture_radial.png', cap: 'L9: bubble hides Capture 50 button; ring clips 150 cap' },
      { src: 'reference/ref_l9_lab_weapons.png', cap: 'Flash L9 ref: 3 weapon buttons clearly visible below prompt' },
      { src: 'reference/ref_endscreen_splash.png', cap: 'Flash L45/L75 EndScreen Part 1: Full-screen cheering Victory! splash (missing)' },
      { src: 'reference/ref_endscreen_stats.png', cap: 'Flash L45/L75 EndScreen Part 2: 4x4 Total information panel (missing)' },
      { src: 'screenshots/47_l9_victory.png', cap: 'L9 Victory modal (and Defeat verified next in shot 48)' },
    ],
  },
];

const overflowRows = pt.overflowRepro
  .map((row) => {
    if (row.case.includes('double_click')) {
      return `<tr>
        <td><code>${esc(row.case)}</code></td>
        <td>Double-click 100% send</td>
        <td>${row.beforeTotal}</td>
        <td>${row.units.map((u) => `${u.n} (${u.phase})`).join(', ')}</td>
        <td>${row.srcAfter}</td>
        <td>${row.sumAfter}</td>
        <td class="bad">${row.lostJellies} vanished</td>
      </tr>`;
    }
    return `<tr>
      <td><code>${esc(row.case)}</code></td>
      <td>${row.case.includes('50pct') ? 'Single-click 50%' : 'Shift+click 100%'}</td>
      <td>${row.requested} requested</td>
      <td>${row.actualBubbleCount} (moving)</td>
      <td>${row.srcAfter}</td>
      <td>${row.actualBubbleCount + row.srcAfter}</td>
      <td class="warn">${row.shortfall} shortfall stranded</td>
    </tr>`;
  })
  .join('\n');

const viewportRows = vpOrder
  .map((id) => {
    const v = vt.viewports[id];
    const m = v.meta;
    const ts = v.titleScreen;
    const sc1 = v.storyCards.card1;
    const lm = v.levelsModal;
    const lt = v.l1TutorialHud;
    const pm = v.pauseMenu;
    const l9 = v.l9LabAndInfoCard;

    const minTitleBtn = Math.min(
      ts.audioBtns.sfx.rect.width,
      ts.audioBtns.sfx.rect.height,
      ts.hatsBtn.rect.height
    );
    const skipBtnH = pm.rows.find((r) => r.label === 'Skip Level')?.rect?.height;
    const maxBubRadOv = Math.max(
      ...l9.intersections.bubbleVsRadialBtns.map((b) => b.area),
      0
    );
    const skipLvOv = Math.max(
      lt.tutorialSkip.overlapsLevelPill.area,
      l9.tutorialSkip.overlapsLevelPill.area
    );
    const skipBldgCount = l9.tutorialSkip.overlappingBuildings.length;
    const skipPos = `${fmt(l9.tutorialSkip.rect.top, 0)}px`;

    return `<tr>
      <td><strong>${esc(vpLabels[id])}</strong><br><span class="muted">${m.width}x${m.height} (dpr ${m.actualDpr})</span></td>
      <td>${fmt(l9.worldScale, 4)}x</td>
      <td class="${minTitleBtn < 44 ? 'bad' : 'ok'}">${fmt(minTitleBtn)}px</td>
      <td class="${sc1.stretchPct > 10 ? 'bad' : 'ok'}">+${fmt(sc1.stretchPct)}% ${esc(sc1.distortionDirection.replace('_', ' '))}</td>
      <td>${lm.grid.columnCount} cols (${lm.grid.rowDistribution.join('+')})</td>
      <td class="${lt.allBtnVsTutorialStrip.overlapPctOfAllBtn > 0 ? 'bad' : 'ok'}">${fmt(lt.allBtnVsTutorialStrip.overlapPctOfAllBtn)}% (${Math.round(lt.allBtnVsTutorialStrip.area)}px&sup2;)</td>
      <td class="${skipLvOv > 0 || skipBldgCount > 0 || l9.tutorialSkip.rect.top === 0 ? 'bad' : 'ok'}">y=${skipPos}${skipLvOv > 0 ? ` / LVL ov ${Math.round(skipLvOv)}px&sup2;` : ''}${skipBldgCount > 0 ? ' / covers l9_b11' : ''}</td>
      <td class="${l9.infoCard.computedCardScale < l9.worldScale ? 'warn' : 'ok'}">${fmt(l9.infoCard.computedCardScale, 3)}x (vs ${fmt(l9.worldScale, 2)}x)</td>
      <td class="${maxBubRadOv > 0 || l9.tutorialBubble.outsideViewport ? 'bad' : 'ok'}">${Math.round(maxBubRadOv)}px&sup2;${l9.tutorialBubble.outsideViewport ? ' + offscreen clip' : ''}</td>
      <td class="${skipBtnH < 44 ? 'warn' : 'ok'}">${fmt(skipBtnH)}px</td>
    </tr>`;
  })
  .join('\n');

const pubFonts = Object.entries(fr.font_audit.public_fonts)
  .map(([name, info]) => {
    return `<tr>
      <td><code>${esc(name)}</code></td>
      <td>${info.size_bytes.toLocaleString()} B</td>
      <td>SWF fid ${info.swf_font_id}</td>
      <td>SWF ${info.swf_define_font3.numGlyphs} glyphs (${esc(info.swf_define_font3.code_table || '94 mapped ASCII 0x21..0x7e, 95 non-empty TTF')})</td>
      <td class="${info.has_ascii_letters ? 'ok' : 'bad'}">${info.has_ascii_letters ? 'Yes (94 ASCII)' : 'NO (digits/dot only)'}</td>
      <td>${info.has_ascii_letters ? 'UI headlines, labels, buttons' : esc(info.source_decompiled_ttf.split('/').pop()) + ' numeric-only font misused on prose'}</td>
    </tr>`;
  })
  .join('\n');

const unexp = Object.values(fr.font_audit.unexported_decompiled_font)[0];

const CUE_ORDER = [
  'house_l0',
  'barracks_l0',
  'barracks_l1',
  'barracks_l2',
  'barracks_l3',
  'barracks_l4',
  'fort_l0',
  'fort_l1',
  'fort_l2',
  'fort_l3',
  'fort_l4',
  'lab_l0',
  'lab_l1',
  'lab_l2',
  'boss_l0',
];

function fmtCoord(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '-';
  return String(Number(Number(n).toFixed(2)));
}

function fmtCueCell(entry, key) {
  const item = entry?.[key];
  if (!item) return '<span class="muted">None</span>';
  return `<code>#${item.char}</code> (<code>${fmtCoord(item.x)}</code>, <code>${fmtCoord(item.y)}</code>)`;
}

const cueOffsetsRows = CUE_ORDER.map((bkey) => {
  const sl = cueData.labels[`${bkey}_sleep`];
  const hl = cueData.labels[`${bkey}_help`];
  const idl = cueData.labels[`${bkey}_idle`];
  const hp = hl?.help;
  const note =
    bkey === 'boss_l0'
      ? `Net ARRRRRRR! bubble origin (${fmtCoord((idl?.idle?.x ?? 0) - 80.2)}, ${fmtCoord((idl?.idle?.y ?? 0) + 8.9)}) top-left; no _sleep frame`
      : hp
        ? `Net Help! bubble origin (${fmtCoord(hp.x + 16.65)}, ${fmtCoord(hp.y - 7.0)}) top-right`
        : '';
  return `<tr>
    <td><code>${esc(bkey)}</code></td>
    <td>${fmtCueCell(sl, 'sleep')}</td>
    <td>${fmtCueCell(hl, 'help')}</td>
    <td>${fmtCueCell(idl, 'idle')}</td>
    <td>${esc(note)}</td>
  </tr>`;
}).join('\n');

const issueCardsHtml = ISSUES.map((iss) => {
  const thumbs = (iss.imgs || [])
    .map(
      (im) => `<figure class="thumb" data-lightbox="${esc(im.src)}" data-cap="${esc(im.cap)}">
        <img src="${esc(im.src)}" alt="${esc(im.cap)}" loading="lazy" />
        <figcaption>${esc(im.cap)}</figcaption>
      </figure>`
    )
    .join('');
  return `<article class="issue-card" data-sev="${esc(iss.severity)}" data-cat="${esc(iss.category)}" data-search="${esc((iss.id + ' ' + iss.title + ' ' + iss.screens + ' ' + iss.rootCause).toLowerCase())}">
    <div class="issue-head">
      <div class="issue-badges">
        <span class="badge id">${esc(iss.id)}</span>
        <span class="badge sev-${esc(iss.severity.toLowerCase())}">${esc(iss.severity)}</span>
        <span class="badge cat">${esc(iss.category)}</span>
      </div>
      <span class="screens-tag">${esc(iss.screens)}</span>
    </div>
    <h3>${esc(iss.title)}</h3>
    <div class="issue-grid">
      <div>
        <h4>Observed Evidence</h4>
        <p>${esc(iss.evidence)}</p>
        <h4>Root Cause</h4>
        <p class="mono-p">${esc(iss.rootCause)}</p>
        <h4>Recommended Fix</h4>
        <p class="fix-p">${esc(iss.fix)}</p>
      </div>
      ${thumbs ? `<div class="issue-thumbs">${thumbs}</div>` : ''}
    </div>
  </article>`;
}).join('\n');

const walkthroughHtml = walkthroughStages
  .map((st) => {
    const imgs = st.imgs
      .map(
        (im) => `<figure class="thumb" data-lightbox="${esc(im.src)}" data-cap="${esc(im.cap)}">
          <img src="${esc(im.src)}" alt="${esc(im.cap)}" loading="lazy" />
          <figcaption>${esc(im.cap)}</figcaption>
        </figure>`
      )
      .join('');
    return `<section class="walk-card">
      <div class="walk-head">
        <h3>${esc(st.step)}</h3>
        <span class="walk-status">${esc(st.status)}</span>
      </div>
      <p>${esc(st.summary)}</p>
      <div class="telemetry-strip">${esc(st.telemetry)}</div>
      <div class="walk-gallery">${imgs}</div>
    </section>`;
  })
  .join('\n');

const vpScreenshots = [
  { src: 'screenshots/vp/vp_qhd_2560x1440_title.png', cap: '2560x1440 Title: Unscaled 69x36 Hats button & black stage frame' },
  { src: 'screenshots/vp/vp_qhd_2560x1440_l9.png', cap: '2560x1440 L9: Info_mc capped at 1.0x vs 2.4x worldScale (4214px^2 bubble collision)' },
  { src: 'screenshots/vp/vp_ultrashort_1600x500_title.png', cap: '1600x500 Ultrashort Title: tight top/bottom fit, black edges' },
  { src: 'screenshots/vp/vp_ultrashort_1600x500_story1.png', cap: '1600x500 Story 1: +140.1% horizontal stretch + right gutter leak' },
  { src: 'screenshots/vp/vp_narrow_desktop_700x900_levels.png', cap: '700x900 Levels: 7+7+1 orphan row wrapping Level 15' },
  { src: 'screenshots/vp/vp_phone_land_844x390_l1.png', cap: '844x390 L1: ALL button overlaps 79.3% into strip & covers text' },
  { src: 'screenshots/vp/vp_phone_land_844x390_l9.png', cap: '844x390 L9: Skip Tutorial covers l9_b11 neutral barracks' },
  { src: 'screenshots/vp/vp_phone_land_844x390_pause.png', cap: '844x390 Pause: Skip Level squashed to 18.44px' },
  { src: 'screenshots/vp/vp_phone_port_390x844_portrait_guard.png', cap: '390x844 Guard: Portrait warning modal' },
  { src: 'screenshots/vp/vp_phone_port_390x844_title.png', cap: '390x844 Title: Tiny 11.3x12.0px audio targets' },
  { src: 'screenshots/vp/vp_phone_port_390x844_story1.png', cap: '390x844 Story 1: +188.4% vertical stretch' },
  { src: 'screenshots/vp/vp_phone_port_390x844_l9.png', cap: '390x844 L9: Skip overlaps LVL 9; bubble clipped x=-23px' },
]
  .map(
    (im) => `<figure class="thumb" data-lightbox="${esc(im.src)}" data-cap="${esc(im.cap)}">
      <img src="${esc(im.src)}" alt="${esc(im.cap)}" loading="lazy" />
      <figcaption>${esc(im.cap)}</figcaption>
    </figure>`
  )
  .join('\n');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="icon" href="data:," />
  <title>Jelly Go! Full UI, Non-Gameplay Redesign &amp; Gameplay Audit Report</title>
  <style>
    :root {
      --bg: #0b101b;
      --surface: #121a2b;
      --surface-2: #182238;
      --border: #253352;
      --text: #e6ecf7;
      --muted: #93a3c4;
      --accent: #38bdf8;
      --crit: #ef4444;
      --high: #f97316;
      --med: #eab308;
      --low: #22c55e;
      --ok: #34d399;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      font-family: var(--sans);
      background: var(--bg);
      color: var(--text);
      line-height: 1.55;
      font-size: 14.5px;
    }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    code {
      font-family: var(--mono);
      font-size: 0.88em;
      background: #0d1526;
      padding: 2px 5px;
      border-radius: 4px;
      color: #a5f3fc;
      border: 1px solid #1e2d4a;
    }
    pre {
      background: #080d17;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 14px;
      overflow-x: auto;
      font-family: var(--mono);
      font-size: 12.5px;
      line-height: 1.48;
      color: #dbeafe;
      position: relative;
      margin: 10px 0 18px;
    }
    .code-hdr {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-top: 16px;
      margin-bottom: -6px;
      padding: 7px 12px;
      background: #162038;
      border: 1px solid var(--border);
      border-bottom: none;
      border-radius: 8px 8px 0 0;
      font-size: 12.5px;
      font-weight: 600;
      color: #cbd5e1;
    }
    .code-hdr + pre {
      margin-top: 0;
      border-top-left-radius: 0;
      border-top-right-radius: 0;
    }
    .copy-btn {
      background: #233252;
      color: var(--text);
      border: 1px solid #354975;
      border-radius: 5px;
      padding: 3px 10px;
      font-size: 11.5px;
      cursor: pointer;
    }
    .copy-btn:hover { background: #2d4069; }
    .layout {
      display: grid;
      grid-template-columns: 260px minmax(0, 1fr);
      min-height: 100vh;
    }
    .sidebar {
      position: sticky;
      top: 0;
      height: 100vh;
      overflow-y: auto;
      background: #0e1524;
      border-right: 1px solid var(--border);
      padding: 20px 16px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .brand h1 {
      font-size: 17px;
      margin: 0 0 4px;
      color: #fff;
      letter-spacing: -0.01em;
    }
    .brand p {
      margin: 0;
      font-size: 12px;
      color: var(--muted);
    }
    .nav-links {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .nav-links a {
      display: block;
      padding: 7px 10px;
      border-radius: 6px;
      color: #cbd5e1;
      font-size: 13px;
      border: 1px solid transparent;
    }
    .nav-links a:hover {
      background: var(--surface-2);
      border-color: var(--border);
      text-decoration: none;
      color: #fff;
    }
    .side-meta {
      margin-top: auto;
      padding-top: 12px;
      border-top: 1px solid var(--border);
      font-size: 11.5px;
      color: var(--muted);
    }
    main {
      padding: 28px 36px 64px;
      max-width: 1360px;
    }
    section.block {
      margin-bottom: 44px;
      scroll-margin-top: 20px;
    }
    h2.sec-title {
      font-size: 21px;
      margin: 0 0 14px;
      padding-bottom: 8px;
      border-bottom: 1px solid var(--border);
      color: #fff;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(155px, 1fr));
      gap: 12px;
      margin-bottom: 20px;
    }
    .kpi {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .kpi .val {
      font-size: 24px;
      font-weight: 700;
      color: #fff;
      line-height: 1.2;
    }
    .kpi .lbl {
      font-size: 12px;
      color: var(--muted);
      margin-top: 4px;
    }
    .kpi.crit .val { color: #f87171; }
    .kpi.high .val { color: #fb923c; }
    .kpi.ok .val { color: var(--ok); }
    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 18px 20px;
      margin-bottom: 16px;
    }
    .spec-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 18px 20px;
      margin-bottom: 18px;
    }
    .spec-card h3 {
      margin: 0 0 10px;
      font-size: 17px;
      color: #7dd3fc;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }
    .spec-tag {
      font-size: 11.5px;
      font-weight: 600;
      padding: 2px 9px;
      border-radius: 999px;
      background: #172554;
      border: 1px solid #2563eb;
      color: #bfdbfe;
    }
    .spec-cols {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 14px;
      margin: 10px 0 14px;
    }
    .spec-box {
      background: #0d1526;
      border: 1px solid #1e2d4a;
      border-radius: 8px;
      padding: 12px 14px;
    }
    .spec-box h4 {
      margin: 0 0 6px;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted);
    }
    .spec-box ul {
      margin: 0;
      padding-left: 17px;
      font-size: 13.2px;
    }
    .spec-box li { margin-bottom: 5px; }
    .callout-confirm {
      background: rgba(52, 211, 153, 0.08);
      border: 1px solid rgba(52, 211, 153, 0.35);
      border-radius: 8px;
      padding: 12px 14px;
      margin: 10px 0 14px;
      font-size: 13.5px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
      margin: 12px 0;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      overflow: hidden;
    }
    th, td {
      padding: 9px 11px;
      text-align: left;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
    }
    th {
      background: #162038;
      color: #cbd5e1;
      font-weight: 600;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    tr:last-child td { border-bottom: none; }
    td.bad { color: #fca5a5; font-weight: 600; }
    td.warn { color: #fde047; font-weight: 600; }
    td.ok { color: #6ee7b7; font-weight: 600; }
    .table-wrap { overflow-x: auto; border-radius: 8px; }
    .walk-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px 18px;
      margin-bottom: 16px;
    }
    .walk-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      margin-bottom: 8px;
    }
    .walk-head h3 { margin: 0; font-size: 16px; color: #fff; }
    .walk-status {
      font-size: 11.5px;
      padding: 3px 9px;
      border-radius: 999px;
      background: #1d2b49;
      border: 1px solid #354c7c;
      color: #bae6fd;
      white-space: nowrap;
    }
    .telemetry-strip {
      font-family: var(--mono);
      font-size: 12px;
      background: #0d1526;
      border: 1px solid #1e2d4a;
      border-radius: 6px;
      padding: 7px 10px;
      color: #a5f3fc;
      margin: 10px 0 12px;
    }
    .walk-gallery, .vp-gallery {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
      gap: 10px;
    }
    .thumb {
      margin: 0;
      background: #0b1120;
      border: 1px solid var(--border);
      border-radius: 8px;
      overflow: hidden;
      cursor: zoom-in;
      transition: border-color 0.15s ease, transform 0.15s ease;
    }
    .thumb:hover {
      border-color: var(--accent);
      transform: translateY(-1px);
    }
    .thumb img {
      display: block;
      width: 100%;
      height: 150px;
      object-fit: cover;
      background: #050811;
    }
    .thumb figcaption {
      padding: 6px 8px;
      font-size: 11.5px;
      color: var(--muted);
      line-height: 1.35;
    }
    .filter-bar {
      position: sticky;
      top: 0;
      z-index: 20;
      background: rgba(11, 16, 27, 0.94);
      backdrop-filter: blur(8px);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
      margin-bottom: 16px;
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
    }
    .chip-group { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .chip {
      background: var(--surface-2);
      color: #cbd5e1;
      border: 1px solid var(--border);
      border-radius: 999px;
      padding: 4px 11px;
      font-size: 12px;
      cursor: pointer;
    }
    .chip.active {
      background: #0284c7;
      border-color: #38bdf8;
      color: #fff;
      font-weight: 600;
    }
    .search-box {
      background: var(--surface);
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 6px;
      padding: 5px 10px;
      font-size: 12.5px;
      min-width: 210px;
    }
    .count-pill {
      margin-left: auto;
      font-size: 12px;
      color: #a5f3fc;
      font-family: var(--mono);
    }
    .issue-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px 18px;
      margin-bottom: 14px;
    }
    .issue-card.hidden { display: none; }
    .issue-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 6px;
    }
    .issue-badges { display: flex; gap: 6px; align-items: center; }
    .badge {
      font-size: 11px;
      font-weight: 700;
      padding: 2px 8px;
      border-radius: 5px;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .badge.id { background: #1e293b; color: #e2e8f0; font-family: var(--mono); }
    .badge.cat { background: #172554; color: #93c5fd; border: 1px solid #1d4ed8; }
    .badge.sev-critical { background: rgba(239, 68, 68, 0.16); color: #fca5a5; border: 1px solid #ef4444; }
    .badge.sev-high { background: rgba(249, 115, 22, 0.16); color: #fdba74; border: 1px solid #f97316; }
    .badge.sev-medium { background: rgba(234, 179, 8, 0.16); color: #fde047; border: 1px solid #eab308; }
    .badge.sev-low { background: rgba(34, 197, 94, 0.16); color: #86efac; border: 1px solid #22c55e; }
    .screens-tag { font-size: 12px; color: var(--muted); }
    .issue-card h3 { margin: 4px 0 10px; font-size: 16.5px; color: #fff; }
    .issue-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.35fr) minmax(240px, 1fr);
      gap: 16px;
      align-items: start;
    }
    .issue-grid h4 {
      margin: 8px 0 3px;
      font-size: 11.5px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted);
    }
    .issue-grid h4:first-child { margin-top: 0; }
    .issue-grid p { margin: 0 0 6px; font-size: 13.5px; }
    .mono-p { font-family: var(--mono); font-size: 12px !important; color: #cbd5e1; }
    .fix-p { color: #d1fae5; }
    .issue-thumbs {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(175px, 1fr));
      gap: 8px;
    }
    .issue-thumbs .thumb img { height: 120px; }
    .waves {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 14px;
    }
    .wave {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px;
    }
    .wave h3 { margin: 0 0 8px; font-size: 15.5px; color: #fff; }
    .wave ul { margin: 0; padding-left: 18px; }
    .wave li { margin-bottom: 6px; font-size: 13.5px; }
    .muted { color: var(--muted); font-size: 12px; }
    .lightbox {
      position: fixed;
      inset: 0;
      background: rgba(3, 6, 14, 0.9);
      display: none;
      align-items: center;
      justify-content: center;
      z-index: 1000;
      padding: 24px;
    }
    .lightbox.open { display: flex; }
    .lb-box {
      max-width: 92vw;
      max-height: 92vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      background: #0f172a;
      border: 1px solid #334155;
      border-radius: 10px;
      padding: 14px;
    }
    .lb-box img {
      max-width: 88vw;
      max-height: 76vh;
      object-fit: contain;
      border-radius: 6px;
      background: #020617;
    }
    .lb-bar {
      width: 100%;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      color: #e2e8f0;
      font-size: 13px;
    }
    .lb-actions { display: flex; gap: 8px; }
    .lb-btn {
      background: #1e293b;
      color: #f8fafc;
      border: 1px solid #475569;
      border-radius: 6px;
      padding: 5px 12px;
      cursor: pointer;
    }
    .lb-btn:hover { background: #334155; }
    @media (max-width: 960px) {
      .layout { grid-template-columns: 1fr; }
      .sidebar { position: static; height: auto; }
      main { padding: 20px 16px 48px; }
      .issue-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
<div class="layout">
  <aside class="sidebar">
    <div class="brand">
      <h1>Jelly Go! Polish Audit</h1>
      <p>Cold Boot to L9, Non-Gameplay UI Blueprint &amp; Flash Recording Parity</p>
    </div>
    <nav class="nav-links">
      <a href="#exec-summary">1. Executive Summary</a>
      <a href="#overflow-999">2. Bubble &gt;999 Overflow Bug</a>
      <a href="#walkthrough">3. Cold Boot to L9 Walkthrough</a>
      <a href="#ui-redesign">4. Non-Gameplay UI Redesign Blueprint</a>
      <a href="#building-cues" style="padding-left:22px;font-size:12px;">4F. Building Cues &amp; Speech Bubbles</a>
      <a href="#responsive-matrix">5. Weird Screen Sizes &amp; Scaling</a>
      <a href="#fonts-audit">6. Font, Glyph &amp; FOIT Audit</a>
      <a href="#issue-catalog">7. Master Issue Catalog (${ISSUES.length})</a>
      <a href="#code-fixes">8. Concrete Code Fixes</a>
      <a href="#roadmap">9. 3-Wave Polish Roadmap</a>
    </nav>
    <div class="side-meta">
      <div>Build: read-only audit on <code>HEAD 46d2e27</code></div>
      <div>Playtest errors: <code>${pt.errors.length}</code> console / <code>${pt.failedUrls.length}</code> HTTP</div>
      <div>Viewport errors: <code>${vt.errors.length}</code> console / <code>${vt.failedUrls.length}</code> HTTP</div>
      <div>Sources: Live Chrome + Flash SWF + User HEVC Recording</div>
    </div>
  </aside>

  <main>
    <section id="exec-summary" class="block">
      <h2 class="sec-title">1. Executive Summary</h2>
      <div class="kpi-grid">
        <div class="kpi"><div class="val">${ISSUES.length}</div><div class="lbl">Distinct Defects Logged</div></div>
        <div class="kpi crit"><div class="val">${sevCounts.Critical}</div><div class="lbl">Critical Flow / UI Blockers</div></div>
        <div class="kpi high"><div class="val">${sevCounts.High}</div><div class="lbl">High UI / Typography Issues</div></div>
        <div class="kpi ok"><div class="val">9 / 9</div><div class="lbl">Levels 1-9 Won (Real Input)</div></div>
        <div class="kpi crit"><div class="val">999</div><div class="lbl">Max Jellies Lost on 2500 Send</div></div>
        <div class="kpi"><div class="val">10</div><div class="lbl">Viewports Measured (390-2560px)</div></div>
      </div>
      <div class="panel">
        <p><strong>Methodology:</strong> Audited cold boot (<code>localStorage</code> cleared) through Level 9, Defeat, four live <code>&gt;999</code> overflow scenarios, and 10 viewports (<code>390x844</code> to <code>2560x1440</code>), then compared all non-gameplay screens directly against decompiled Flash AS3/SVGs, the full 1-75 walkthrough, and the user's Ruffle screen recording (<code>Screen Recording 2026-12-13 at 23.15.13.mp4</code>).</p>
        <p><strong>Top Priority Themes:</strong></p>
        <ol>
          <li><strong>Non-Gameplay UI Architecture Gaps (Section 4):</strong> The current Level Picker (<code>724x358px</code> dark popup with abstract dots), Pause Menu (crammed custom rows + dead <code>Quality</code> row + missing sliding options drawer), missing L45/L75 <code>EndScreen</code> splash &amp; <code>Total information</code> + follow-on Achievements flow, and Hats/Achievements layouts diverge from the clear comic structure seen in the Flash recording.</li>
          <li><strong>Bubble dispatch &amp; merge clamping (<code>simulation.ts:441-505</code>):</strong> Single-bubble <code>999</code> limit silently destroys up to <code>999</code> jellies per double-click merge at <code>2500</code> and strands excess counts in source buildings.</li>
          <li><strong>Building speech bubbles &amp; status cues (Section 4F / <code>ISS-22</code>):</strong> Plain sans-serif top-right <code>Zzz</code> and blinking red <code>!</code> in 11-glyph Calibri replace Flash stylized top-left drifting <code>Zzz</code> with closed eyes, white comic <code>Help!</code> bubbles + <code>building_help1/2.mp3</code>, Pirate Boss <code>ARRRRRRR!</code> comic bubbles, silent 40-frame idle eye glances, and frozen guards.</li>
          <li><strong>Fixed-px HUD &amp; Info_mc scale clamp (<code>hud.ts:936</code>, <code>styles.css</code>):</strong> Non-gameplay UI ignores viewport proportions, making HUD pills/Info_mc tiny on <code>2560x1440</code> (<code>1.0x</code> vs <code>2.4x</code> worldScale), clipping power bar text on phones, and shrinking buttons below <code>44px</code>.</li>
          <li><strong>Tutorial positioning, null-highlight blanking &amp; hat suppression (<code>styles.css:1478</code>, <code>hud.ts:808</code>, <code>tutorialController.ts:73</code>):</strong> Scoped <code>--jg-tut-h</code> pins <code>Skip Tutorial</code> to <code>y=0</code>, <code>ALL</code> overlaps tutorial text by <code>72-79%</code>, bubbles hide Lab radials or vanish on <code>null</code> highlights, and player hats are stripped on tutorial levels.</li>
          <li><strong>Story distortion, <code>sandboxUnlock: true</code> &amp; 11-glyph TTF subsets:</strong> Story stretches up to <code>+188.4%</code> vertically / <code>+140.1%</code> horizontally, <code>sandboxUnlock</code> unlocks all 75 levels on first boot, and numeric-only Calibri fonts break English prose while <code>font-display: block</code> causes boot FOIT.</li>
        </ol>
      </div>
    </section>

    <section id="overflow-999" class="block">
      <h2 class="sec-title">2. Gameplay Bug Deep-Dive: Bubble &gt;999 Overflow &amp; Vanishing Jellies</h2>
      <div class="panel">
        <p>The original Flash ActionScript (<code>class_51.as:241-309</code>, <code>class_169.as:152-183</code>) clamped moving units at <code>999</code> while allowing buildings up to <code>9999</code> (<code>class_125.as:259-269</code>). The TypeScript port reproduces both the cap and the destructive merge arithmetic verbatim in <code>src/game/simulation.ts:441-505</code>.</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Test Case</th><th>Input Action</th><th>Source / Request</th><th>Moving Bubble</th><th>Source Left</th><th>Total Accounted</th><th>Bug Outcome</th></tr>
            </thead>
            <tbody>${overflowRows}</tbody>
          </table>
        </div>
        <p><strong>Why 2500 double-click loses 999 jellies:</strong> Click 1 (<code>sendTroops</code>) computes <code>Math.min(Math.round(2500 * 0.5), 999) = 999</code>, leaving <code>1501</code>. Click 2 within <code>650ms</code> triggers <code>mergeOrSendRemaining</code>, setting <code>amount = Math.min(1501, 999) = 999</code>, deducting <code>999</code> from source (leaving <code>502</code>), and merging into the existing <code>999</code> bubble with <code>u.n = Math.min(999 + 999, 999) = 999</code>. Net effect: <code>999</code> jellies vanish and <code>502</code> stay stranded.</p>
      </div>
      <div class="walk-gallery">
        <figure class="thumb" data-lightbox="screenshots/49_overflow_1200_dblclick.png" data-cap="1200 jellies double-click: source drops to 0 (refills to 1), single 999 bubble leaves, 200 net jellies lost">
          <img src="screenshots/49_overflow_1200_dblclick.png" alt="1200 overflow" loading="lazy" />
          <figcaption>49: 1200 double-click -&gt; 999 bubble + 1 source (200 net / 201 merge lost)</figcaption>
        </figure>
        <figure class="thumb" data-lightbox="screenshots/50_overflow_2500_dblclick.png" data-cap="2500 jellies double-click: 501/502 stranded at source, single 999 bubble leaves, 999 jellies destroyed">
          <img src="screenshots/50_overflow_2500_dblclick.png" alt="2500 double-click overflow" loading="lazy" />
          <figcaption>50: 2500 double-click -&gt; 999 bubble + 501/502 source (999 destroyed, power bar reads 1500)</figcaption>
        </figure>
      </div>
    </section>

    <section id="walkthrough" class="block">
      <h2 class="sec-title">3. Chronological Walkthrough: Cold Boot through Level 9 &amp; Defeat</h2>
      ${walkthroughHtml}
    </section>

    <section id="ui-redesign" class="block">
      <h2 class="sec-title">4. Non-Gameplay UI Redesign Blueprint (Flash Parity + Modern UX)</h2>
      <div class="panel">
        <p>Based on your screen recording and product direction: preserve what makes the Flash non-gameplay flow clear (full-screen Level Picker with real map previews, clean Pause menu with sliding options drawer, L45/L75 <code>EndScreen</code> -&gt; Achievements transition, Hats carousel across all levels/buildings), remove third-party/dead clutter (<code>GAMES1.COM</code>, <code>More games</code>, unnecessary Pause <code>Quality</code> row, Preloader <code>Play</code>/ad cutscenes), and adapt interactions cleanly for touchscreens.</p>
      </div>

      <article class="spec-card">
        <h3>4A. Full-Screen Level Picker &amp; Touchscreen Hover Preview Solution <span class="spec-tag">Priority 1 / ISS-12</span></h3>
        <div class="spec-cols">
          <div class="spec-box">
            <h4>What Flash Recording Shows &amp; What to Keep</h4>
            <ul>
              <li>Full-screen <code>LevelScreen</code> layout: sky/<code>Jelly Go!</code> header, purple slime board, green grass footer with <code>Menu</code> (left) and <code>Play</code> (right).</li>
              <li>Fixed <strong>5x3 grid</strong> (15 tiles/page x 5 pages), bold numbers + 3 stars + current/next-level red flagpole marker (<code>var_356</code> at <code>class_32.as:77-83</code>), orange arrows, 5 page dots, and tier badges: <code>Easy</code> (1-30), <code>Normal</code> (31-60), <code>Hard</code> (61-75).</li>
              <li>Top-right <code>Sound</code> &amp; <code>Music</code> toggles + <code>Total score</code>.</li>
              <li>Bottom-right board actions: <code>Achievements</code> trophy button and <code>Hats</code> jelly button (with <code>new</code> ribbon when earned).</li>
              <li>Right-hand <strong>tilted white polaroid frame showing the actual 4:3 gameplay map</strong> (grayscale + lock badge when locked per <code>class_32.as:214-229</code>). Pre-render <code>public/assets/previews/l1.webp..l75.webp</code> (<code>560x420</code>) offline via <code>WorldRenderer</code> so maps load instantaneously without runtime simulation cost or Flash UI chrome.</li>
              <li><strong>Remove:</strong> top-left <code>GAMES1.COM</code> logo and bottom <code>More games</code> button.</li>
            </ul>
          </div>
          <div class="spec-box">
            <h4>Touchscreen Preview-on-Hover UX Design</h4>
            <ul>
              <li><strong>Desktop (<code>pointerType === 'mouse'</code>):</strong> Hovering any tile (unlocked or locked) immediately swaps the right-hand real map polaroid (canceling a 1000ms revert timer on <code>mouseout</code> matching <code>class_32.as:144-160</code>). Clicking an unlocked tile launches it directly; clicking <code>Play</code> or the polaroid preview launches the highlighted/current level.</li>
              <li><strong>Touchscreen (<code>pointerType === 'touch'</code> / coarse pointer):</strong> Replace impossible hover with a deterministic <strong>Two-Step Preview-Then-Play</strong> flow:
                <ol>
                  <li><strong>Tap 1</strong> on any tile highlights it in golden-orange, updates the tilted real map preview + info line (<code>Level 19 - 3 Stars - Best 420</code> or <code>Locked</code>), and updates the bottom-right footer CTA to <code>Play Lvl 19</code> (disabled if locked).</li>
                  <li><strong>Tap 2</strong> on that same unlocked tile, tapping <code>Play Lvl 19</code>, or tapping the <strong>preview polaroid itself</strong> starts the level.</li>
                </ol>
              </li>
              <li><strong>Narrow Portrait Screens (&lt;720px wide):</strong> Stack the real map preview card cleanly <em>above</em> the 5x3 grid so tapping tiles never hides the preview off-screen or forces scrolling.</li>
            </ul>
          </div>
        </div>
        <div class="walk-gallery">
          <figure class="thumb" data-lightbox="screenshots/13_level_select_page1.png" data-cap="Current Port: Cramped dark popup, 8+7 wrap, dark dot box, * STORY leak">
            <img src="screenshots/13_level_select_page1.png" alt="Current level select" loading="lazy" />
            <figcaption>Current: Tiny popup modal with dark dots</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_rec_level_select_easy.png" data-cap="Flash Recording (Page 1 Easy): Fixed 5x3 grid, 3-star tiles, tilted L7 map hover preview">
            <img src="reference/ref_rec_level_select_easy.png" alt="Flash Easy Level Picker" loading="lazy" />
            <figcaption>Target Layout (Easy): 5x3 + tilted L7 real map preview</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_rec_level_select_hard.png" data-cap="Flash Recording (Page 5 Hard): 61-75 tier, current-level red flag on tile 75, L75 map preview">
            <img src="reference/ref_rec_level_select_hard.png" alt="Flash Hard Level Picker" loading="lazy" />
            <figcaption>Target Layout (Hard): L75 preview &amp; current-level red flag</figcaption>
          </figure>
        </div>
      </article>

      <article class="spec-card">
        <h3>4B. Play / Pause Menu &amp; Sliding Options Drawer (No Quality Mode) <span class="spec-tag">Priority 2 / ISS-11</span></h3>
        <div class="spec-cols">
          <div class="spec-box">
            <h4>Target Pause Panel Structure</h4>
            <ul>
              <li>Keep the clean Flash white-framed purple slime card (<code>DefineSprite_1438_PauseMenu_mc__-9S</code>) with crisp gold <code>Pause</code> title and spacious full-row text links that glow yellow on hover/focus (<code>&gt;=44px</code> hit height).</li>
              <li>Stacked links (4 clean rows): <strong>Resume</strong>, <strong>Next level</strong> (if beaten) or <strong>Skip level x N</strong> (if unbeaten &amp; non-boss), <strong>Achievements</strong>, <strong>Quit</strong> (to Level Picker).</li>
              <li><strong>Sliding <code>options</code> Pull-Tab:</strong> Clicking <code>options</code> smoothly slides the purple drawer down (<code>transition: transform 0.35s ease</code>) exposing <strong>ONLY <code>Music [on/off]</code> and <code>Sound [on/off]</code></strong> toggles plus a <code>close x</code> tab.</li>
            </ul>
          </div>
          <div class="spec-box">
            <h4>What to Remove vs Current Port</h4>
            <ul>
              <li><strong>Remove <code>Quality (Low / Med / High)</code> row completely:</strong> Web Canvas/Pixi port has no meaningful quality preset to warrant UI space.</li>
              <li><strong>Remove <code>More games</code> &amp; dev <code>UNLOCK ALL ON</code> button</strong> from the player Pause card (keep <code>?unlockAll=1</code> URL query for dev testing only).</li>
              <li><strong>Remove duplicate <code>Restart</code> from Pause card:</strong> Keep Restart as a dedicated one-click HUD button next to Pause in the corner (wired to unused <code>./assets/ui/btn_quick_restart.svg</code> and <code>./assets/ui/btn_pause.svg</code> instead of inline SVG gear).</li>
            </ul>
          </div>
        </div>
        <div class="walk-gallery">
          <figure class="thumb" data-lightbox="screenshots/20_l1_pause_menu.png" data-cap="Current Pause: 4 custom rows crammed in 3-slot SVG, 20.5px Skip Level, Quality/Unlock clutter">
            <img src="screenshots/20_l1_pause_menu.png" alt="Current Pause" loading="lazy" />
            <figcaption>Current: Crammed rows &amp; dead Quality toggles</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_rec_pause_collapsed.png" data-cap="Flash Rec Pause (Collapsed): Clean 5-row menu + hanging options pull-tab + HUD quick-restart &amp; pause circles">
            <img src="reference/ref_rec_pause_collapsed.png" alt="Flash Pause Collapsed" loading="lazy" />
            <figcaption>Target Collapsed: Crisp 4-row card + options tab</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_rec_pause_options.png" data-cap="Flash Rec Pause (Options Open): Compact drawer (keep Music &amp; Sound only; drop Quality row)">
            <img src="reference/ref_rec_pause_options.png" alt="Flash Pause Options" loading="lazy" />
            <figcaption>Target Options Drawer: Slide-down Music &amp; Sound only</figcaption>
          </figure>
        </div>
      </article>

      <article class="spec-card">
        <h3>4C. Level 45 &amp; Level 75 Victory / EndScreen -&gt; Achievements Sequence <span class="spec-tag">Priority 3 / ISS-20</span></h3>
        <div class="spec-cols">
          <div class="spec-box">
            <h4>Target 4-Step Flow (Flash EndScreen + User Follow-On Request)</h4>
            <ul>
              <li><strong>Step 1 (Victory Rollup):</strong> Beating L45 (<code>King</code>) or L75 (<code>Hero</code>) first displays the normal level Victory popup (score counters, stars, achievement toast, <code>New hats available</code>).</li>
              <li><strong>Step 2 (Full-Screen Splash):</strong> Advancing fades into Flash full-screen <code>EndScreen</code> (<code>class_25.as</code>, <code>ref_endscreen_splash.png</code>): cheering blue Barracks, Lab, and Fort under a pink sunburst banner reading <code>Victory!</code> (shown on replays too in Flash, <code>class_27.as:179-182</code>).</li>
              <li><strong>Step 3 (Total Information Card):</strong> After 3.5-4s (or click), backdrop dims and the white-framed <strong>4x4 16-icon <code>Total information</code></strong> card slides up (<code>ref_endscreen_stats.png</code>: <code>Captured buildings</code>, <code>Total upgrades</code>, <code>Enemies killed</code>, <code>Jellies produced</code>, <code>Created barracks/forts/labs</code>, <code>Upgrades cost</code>, <code>Top barracks/forts/labs</code>, <code>Killed by forts</code>, <code>Freeze/Infect/Capture used</code>, <code>Bonuses</code>, plus <code>Total score</code> and <code>Close</code>).</li>
              <li><strong>Step 4 (Achievements Right After):</strong> In Flash, <code>Close</code> returns to <code>LevelScreen</code> (<code>Main.as:59-62</code>, <code>class_25.as:63-66</code>). Per your product direction, wire <code>Close</code> to open the <strong>3x3 comic Achievements overlay</strong> immediately so players inspect their newly earned trophies/hats before returning to Level Picker.</li>
            </ul>
          </div>
          <div class="spec-box">
            <h4>Why Current Implementation Fails</h4>
            <ul>
              <li><code>hud.ts:1690-1694</code> skips Step 1 Victory popup completely whenever <code>endingOnNextVictory</code> is true.</li>
              <li><code>achievements.ts:68-72</code> blocks replay EndScreens once <code>King</code>/<code>Hero</code> is unlocked (unlike <code>class_27.as:179-182</code>).</li>
              <li><code>hud.ts:1633-1686</code> draws a flat dark CSS text grid (<code>"The End!"</code>) broken by 11-glyph Calibri instead of <code>DefineSprite_198_EndScreen__-3M</code> artwork.</li>
              <li><code>hud.ts:1683</code> routes <code>ending-close</code> straight to <code>openLevelsModal()</code> rather than <code>openAchievementsModal()</code> -&gt; <code>openLevelsModal()</code>.</li>
            </ul>
          </div>
        </div>
        <div class="walk-gallery">
          <figure class="thumb" data-lightbox="reference/ref_endscreen_splash.png" data-cap="EndScreen Step 2: Cheering blue jellies full-screen Victory! splash">
            <img src="reference/ref_endscreen_splash.png" alt="Flash EndScreen Splash" loading="lazy" />
            <figcaption>EndScreen Part 1: Full-screen "Victory!" celebration</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_endscreen_stats.png" data-cap="EndScreen Step 3: 4x4 16-icon Total information panel sliding over Victory! backdrop">
            <img src="reference/ref_endscreen_stats.png" alt="Flash EndScreen Total Info" loading="lazy" />
            <figcaption>EndScreen Part 2: 16-icon "Total information" card</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_rec_achievements.png" data-cap="Requested Follow-on Step 4: Achievements 3x3 overlay right after EndScreen Close">
            <img src="reference/ref_rec_achievements.png" alt="Flash Achievements After EndScreen" loading="lazy" />
            <figcaption>Target Step 4: Achievements modal right after Close</figcaption>
          </figure>
        </div>
      </article>

      <article class="spec-card">
        <h3>4D. Start Page, Credits Link (<code>ashcx.github.io</code>) &amp; Intentional Scope Cuts <span class="spec-tag">ISS-14 / ISS-15</span></h3>
        <div class="spec-cols">
          <div class="spec-box">
            <h4>Start Page &amp; Credits Updates</h4>
            <ul>
              <li><strong>Keep Start Page art &amp; layout:</strong> Fill viewport cleanly without black letterbox bars; keep golden hover highlight on <code>START</code> and <code>Credits</code>; make <code>Sound</code> &amp; <code>Music</code> toggles <code>&gt;=44x44px</code>.</li>
              <li><strong>Remove from Start Page:</strong> <code>GAMES1.COM</code> logo, dead <code>More games</code> button, and the floating top-right <code>Hats</code> button (Hats is accessed cleanly via Level Picker and Victory).</li>
              <li><strong>Credits Modal:</strong> Clean single comic border crediting the original Flash game (<code>Avox Games</code>) and linking to your site: <a href="https://ashcx.github.io" target="_blank" rel="noopener noreferrer"><code>https://ashcx.github.io</code></a>.</li>
            </ul>
          </div>
          <div class="spec-box">
            <h4>Confirmed Intentional Scope Cuts</h4>
            <ul>
              <li><strong>Skip Flash Preloader <code>Play</code> page:</strong> No empty ad-frame preloader + sliding Play CTA needed on modern web load.</li>
              <li><strong>Skip <code>GAMES1.COM</code> sponsor cutscene:</strong> Load straight into the Start Page after fast web font/asset load (fixing FOIT via <code>font-display: swap</code>).</li>
              <li><strong>Skip all external <code>More games</code> portal links:</strong> Remove across Start, Level Picker, Pause, and Victory.</li>
            </ul>
          </div>
        </div>
        <div class="walk-gallery">
          <figure class="thumb" data-lightbox="reference/ref_rec_start.png" data-cap="Flash Start Page reference (remove GAMES1.COM and More games in final web version)">
            <img src="reference/ref_rec_start.png" alt="Flash Start Page" loading="lazy" />
            <figcaption>Start Page Ref: Clean art + gold START hover (strip sponsor/More games)</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="screenshots/02_title_screen.png" data-cap="Current Start Page: Black frame padding, GAMES1.COM, dead More games, top-right Hats">
            <img src="screenshots/02_title_screen.png" alt="Current Start Page" loading="lazy" />
            <figcaption>Current: Black borders + extra Hats pill</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="screenshots/03_title_credits.png" data-cap="Current Credits: Remove nested black inner border and add clickable https://ashcx.github.io link">
            <img src="screenshots/03_title_credits.png" alt="Current Credits" loading="lazy" />
            <figcaption>Current Credits: Nested border + add ashcx.github.io link</figcaption>
          </figure>
        </div>
      </article>

      <article class="spec-card">
        <h3>4E. Hats Verification Across All Building Types, Carousel &amp; Achievements 3x3 <span class="spec-tag">ISS-19 / ISS-21</span></h3>
        <div class="callout-confirm">
          <strong>Hats Answer Confirmed Against Flash AS3 &amp; Web Port:</strong> You are right about building types, with one subtlety on tutorial levels: in Flash, player hats apply to <strong>every blue building regardless of building type</strong> across all 15 <code>DefineSprite_2204_Building_mc</code> sprites (<code>house_l0</code>, <code>barracks_l0..l4</code>, <code>fort_l0..l4</code>, <code>lab_l0..l2</code>, and <code>boss_l0</code> all mount <code>id="hats"</code>), and <code>worldRenderer.ts:798-814</code> renders hats on all 15 types identically in the web port. <strong>One exception in both versions:</strong> Flash's own tutorial controller (<code>class_118.as:80-84,529-535</code>) clears hats (<code>param1.hat = ""</code>) on the 7 tutorial levels (<code>L1-L5, L8-L10</code>), and <code>src/ui/tutorialController.ts:73</code> + <code>src/main.ts:255</code> copied that behavior. Removing those lines lets hats show on tutorial levels too if desired.
        </div>
        <div class="spec-cols">
          <div class="spec-box">
            <h4>Hats Filmstrip Carousel Upgrade</h4>
            <ul>
              <li>Replace the cramped 17-card grid (<code>8.5px</code> unlock copy) with Flash's interactive <strong>filmstrip carousel</strong> (<code>DefineSprite_372_HatsMenu_mc__-4U</code>): flanking filmstrip thumbnails, tilted center polaroid preview, red equipped-star ribbon, bold readable requirement text, left/right orange arrows + touch swipe, <code>SELECT</code>, and <code>Close</code> (removing Flash's bottom-left <code>GAMES1.COM</code> logo).</li>
            </ul>
          </div>
          <div class="spec-box">
            <h4>Achievements 3x3 Comic Grid Upgrade</h4>
            <ul>
              <li>Replace generic star cards with Flash's <strong>3x3 comic illustration tiles</strong> (<code>DefineSprite_1518_AchievementsMenu_mc__-JF</code> across 2 pages: Student, Lucky, Marksman, Ice age, Pandemic, Capturer, Factory, Stronghold, Mass destruction, etc.) paired with readable Komika titles &amp; full-charset requirement text.</li>
            </ul>
          </div>
        </div>
        <div class="walk-gallery">
          <figure class="thumb" data-lightbox="reference/ref_rec_hats_carousel.png" data-cap="Flash Hats Filmstrip Carousel: Featured polaroid center, flanking slots, readable text, SELECT &amp; Close">
            <img src="reference/ref_rec_hats_carousel.png" alt="Flash Hats Carousel" loading="lazy" />
            <figcaption>Target Hats UI: Polaroid filmstrip carousel</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_rec_achievements.png" data-cap="Flash Achievements 3x3: Unique comic artwork per badge, 2 pages">
            <img src="reference/ref_rec_achievements.png" alt="Flash Achievements" loading="lazy" />
            <figcaption>Target Achievements UI: 3x3 comic illustrations</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="screenshots/04_title_hats.png" data-cap="Current Hats: 7+7+3 grid with tiny 8.5px labels">
            <img src="screenshots/04_title_hats.png" alt="Current Hats Grid" loading="lazy" />
            <figcaption>Current Hats: 7+7+3 small grid</figcaption>
          </figure>
        </div>
      </article>

      <article id="building-cues" class="spec-card">
        <h3>4F. Building Speech Bubbles &amp; Status Cues (1-to-1 Flash Spec) <span class="spec-tag">ISS-22 / 35 fps SWF</span></h3>
        <div class="callout-confirm">
          <strong>Exhaustive SWF Speech Cue Audit (Answer on Text Variants):</strong> Dumping the full Flash SWF (<code>JellyGo_renamed.swf</code>, <code>${fmtCoord(cueData.fps)} fps</code>) and inspecting all <code>135</code> frame labels inside <code>DefineSprite 2204</code> (<code>Building_mc</code>), every <code>var_420</code> / <code>var_384</code> / <code>var_393</code> instance, and every child shape/text tag proves there are <strong>only three building text/symbol cues in the entire original game</strong>: stylized <code>Zzz</code> (<code>sleep</code>, <code>#1635</code>), comic speech bubble <code>Help!</code> (<code>help</code>, <code>#1645</code>), and Pirate Boss speech bubble <code>ARRRRRRR!</code> (<code>boss_l0_idle</code>, <code>#2201</code>). Non-boss <code>idle</code> states (house, barracks, fort, lab) play silent 40-frame glancing-pupil animations (<code>#1653</code>, <code>#1883..#2024</code>, <code>#2094..#2175</code>), with no fourth text phrase anywhere in the SWF. Implementing these exact four animations plus closed-eye <code>_sleep</code> and wide-eye <code>_help</code> face frames achieves 1-to-1 Flash fidelity.
        </div>
        <div class="spec-cols">
          <div class="spec-box">
            <h4>Exact Flash State Priority Machine (<code>class_113.as</code> &amp; <code>class_125.as</code>)</h4>
            <ul>
              <li><strong>Ordered Priority Table (<code>class_113.name_2</code>, <code>0..12</code>):</strong> <code>"" (0) &lt; sleep (1) &lt; idle (2) &lt; rejoice (3) &lt; over (4) &lt; help (5) &lt; shoot (6) &lt; fight (7) &lt; superweapon (8) &lt; barracks (9) &lt; fort (10) &lt; lab (11) &lt; upgrade (12)</code>.</li>
              <li><strong>Strictly-Greater Rule (<code>class_125.as:290</code>):</strong> <code>if (priority(state) &gt; priority(current) || forced)</code>, so repeating <code>sleep</code> every <code>1s</code> or launching a second wave during an active <code>help</code> bubble never restarts the timeline clip mid-flight.</li>
              <li><strong>5s Idle Clock &amp; 1s Poll (<code>class_128.as:21-23,100-128</code>):</strong> Every state transition stamps <code>var_399 = getTimer()</code> (<code>class_125.as:335</code>). Every <code>1.0s</code> (<code>const_136</code>), buildings idle &gt; <code>5000ms</code> (<code>const_168</code>) check neutral sleep or non-neutral idle.</li>
              <li><strong>Frozen Block &amp; Fort Wake-Up (<code>class_125.as:340,652-677</code>):</strong> <code>freeze()</code> sets <code>frozen = true</code> and forces <code>""</code>, and <code>method_86()</code> no-ops while frozen so frozen neutral buildings never show <code>Zzz</code> or <code>Help!</code>. Firing a fort calls <code>shoot()</code> (<code>class_51.as:516</code>), forcing <code>""</code> out of <code>sleep</code>.</li>
            </ul>
          </div>
          <div class="spec-box">
            <h4>6 Discrepancies in Current Web Port (<code>worldRenderer.ts</code> &amp; <code>audio.ts</code>)</h4>
            <ul>
              <li><strong>1. Missing Glyph Fallback Font:</strong> <code>worldRenderer.ts:450-462</code> renders <code>stateText</code> with <code>JellyCalibriBold</code>, which lacks <code>!</code>, <code>Z</code>, and <code>z</code> glyphs, dropping to bare sans-serif <code>"!"</code> (<code>26px #ff5252</code>) and <code>"Zzz"</code> (<code>17px #bcd8ff</code>).</li>
              <li><strong>2. Wrong Anchor Corner:</strong> <code>worldRenderer.ts:847-848</code> puts both cues top-right at <code>(30*scale, -40*scale)</code>. Flash puts <code>Zzz</code> and Boss <code>ARRRRRRR!</code> on the <strong>top-left</strong>, and only <code>Help!</code> on the top-right.</li>
              <li><strong>3. Frozen Buildings Not Excluded:</strong> <code>simulation.ts:523</code> turns frozen buildings <code>neutral</code>, and <code>worldRenderer.ts:835-836</code> omits <code>!b.frozen</code> on both <code>cueHelp</code> and <code>cueSleep</code>, letting ice-locked buildings show <code>Zzz</code>/<code>!</code> (also keep <code>idleSince</code> driven by state changes per <code>class_125.as:335</code> rather than resetting on every count tick at lines <code>829-833</code>).</li>
              <li><strong>4. Continuous Help &amp; Unused SFX:</strong> <code>worldRenderer.ts:740-747,835</code> checks <code>hostileMax</code> every frame instead of Flash <code>2.571s</code> one-shot on launch, and never triggers preloaded <code>building_help1/2.mp3</code> (<code>audio.ts:35-36</code>).</li>
              <li><strong>5. Invisible Boss Taunt:</strong> <code>ai.ts:1008,1018</code> emits <code>boss_idle</code> and <code>audio.ts:365-366</code> plays <code>boss_idle.mp3</code>, but <code>worldRenderer.ts</code> drops the event without showing <code>ARRRRRRR!</code>.</li>
              <li><strong>6. Quality Coupling &amp; Missing Eye Glances:</strong> Non-boss 40f eye glances are absent, and <code>worldRenderer.ts:223</code> disables cues on <code>quality === 'low'</code>.</li>
            </ul>
          </div>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Cue / State (Priority)</th>
                <th>SWF Clip &amp; Length (35 fps)</th>
                <th>Exact Keyframe Motion (px = twips/20)</th>
                <th>Exact Trigger Rules (AS3)</th>
                <th>Building Face &amp; Audio</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Sleep</strong><br><code>"sleep"</code> (<code>1</code>)</td>
                <td><code>var_420</code> = <code>#1635</code><br><code>60</code> frames (<code>1.714s</code> continuous loop)<br>1f wrapper <code>#1634</code> (shape <code>#1633</code> <code>Z</code>)</td>
                <td>Two staggered <code>Z</code> sprites 30 frames apart drift diagonally up-left from <code>(-6.05, -3.15)</code> scaling <code>0.5926 -&gt; 0.9375</code> and fading alpha <code>1.0 -&gt; 0.0</code> at <code>(-25.8, -19.4)</code> (second <code>Z</code> starts f1 at <code>(-16.2, -11.55)</code> scale <code>0.771</code>, alpha <code>0.4805</code>).</td>
                <td>All neutral buildings enter <code>"sleep"</code> on level init (<code>class_128.as:81-84</code>), plus every <code>1s</code> tick if unfrozen, neutral, and idle &gt; <code>5000ms</code> (<code>class_128.as:115-120</code>). <code>boss_l0</code> has no <code>_sleep</code> label.</td>
                <td><code>_sleep</code> closed-eye static frame (<code>jelly</code> 1f).<br>SFX: None.</td>
              </tr>
              <tr>
                <td><strong>Help!</strong><br><code>"help"</code> (<code>5</code>)</td>
                <td><code>var_384</code> = <code>#1645</code><br><code>90</code> frames (<code>2.571s</code> one-shot -&gt; <code>""</code>)<br>1f bubble <code>#1642</code> (shape <code>#1641</code>) + 1f text <code>#1644</code> (shape <code>#1643</code>)</td>
                <td>Bubble at <code>(16.65, -7.0)</code> pops from scale <code>(0.2333, 0.3694) -&gt; (1.0, 1.0)</code> &amp; alpha <code>0 -&gt; 1</code> f1..10, holds f10..85, then shrinks back &amp; fades <code>1 -&gt; 0</code> f86..90. Text <code>"Help!"</code> at <code>(25.05, -29.65)</code> fades in f7..15, holds f15..80, fades out f81..85 (removed f86).</td>
                <td>Fires once when a hostile unit is dispatched toward <code>target</code> (<code>unit.color != target.color</code>) with <code>unit.n &gt; buildingStrength(target, 5) * 0.9</code> (<code>class_128.as:155-163</code>). Blocked if frozen or busy in state &gt;= 5.</td>
                <td><code>_help</code> wide panicked eyes on 14 non-boss types (<code>boss_l0_help</code> reuses <code>jelly #2190</code>).<br>SFX: 50/50 <code>building_help1</code> or <code>building_help2</code> (<code>class_109.as:38</code>).</td>
              </tr>
              <tr>
                <td><strong>Boss Taunt</strong><br><code>boss_l0 "idle"</code> (<code>2</code>)</td>
                <td><code>var_393</code> = <code>#2201</code><br><code>90</code> frames (<code>2.571s</code> one-shot -&gt; <code>""</code>)<br>1f bubble <code>#2198</code> (shape <code>#2197</code>) + 1f text <code>#2200</code> (shape <code>#2199</code>)</td>
                <td>Parent at <code>(55.7, -24.75)</code>; inner bubble at <code>(-80.2, 8.9)</code> = net top-left <code>(-24.5, -15.85)</code>, <strong>horizontally flipped</strong> from <code>sx=-0.1707, sy=0.4609</code> alpha <code>0</code> to <code>sx=-1.1389, sy=1.1389</code> alpha <code>1</code> f1..10, holds f10..80, shrinks/fades f81..90. Text <code>"ARRRRRRR!"</code> slides <code>(-109.1, -1.65) -&gt; (-122.35, -5.15)</code> &amp; scales <code>0.4778 -&gt; 1.127</code> f6..10, holds f10..80, reverses/fades f81..85 (removed f86).</td>
                <td>(1) Boss AI first <code>think()</code> (<code>class_184.as:49-54</code>); (2) Boss AI when Boss is sole remaining building every <code>17</code> think cycles (after <code>16</code> increments, <code>var_263 &gt; 15</code>, <code>class_184.as:18-20,55-66</code>); (3) <code>1s</code> ambient 10% roll if non-blue &amp; idle &gt; 5s (<code>class_128.as:121-124</code>).</td>
                <td><code>jelly #2196</code> (40f roar eye motion).<br>SFX: <code>boss_idle.mp3</code> (<code>class_109.as:42-45</code>).</td>
              </tr>
              <tr>
                <td><strong>Non-Boss Idle</strong><br><code>"idle"</code> (<code>2</code>)</td>
                <td><code>var_393</code> = <code>#1653</code> (house/barracks), <code>#1883..#2024</code> (fort), <code>#2094..#2175</code> (lab)<br><code>40</code> frames (<code>1.143s</code> -&gt; <code>""</code>)</td>
                <td>Zero text bubble. Single pupil wrapper <code>#1652</code> (shape <code>#1651</code>): house/barracks <code>#1653</code> places two instances (right <code>(4.95,-9.0)</code> <code>0.7437x</code>, left <code>(-5.7,-8.85)</code> <code>0.6259x</code>) and forts <code>#1883..#2024</code> place one pupil clipped by eye-socket <code>&lt;clipPath&gt;</code> mask <code>#1882</code>; both sweep left f1..10, right f25, center f40. Labs <code>#2094..#2175</code> orbit &amp; rotate one unclipped pupil in 2D across f1..40.</td>
                <td>Every <code>1s</code> tick (<code>class_128.as:108-127</code>), iterates buildings; first unfrozen non-neutral, non-overflowing (<code>n &lt;= capacity</code>) building with idle &gt; <code>5000ms</code> rolling <code>Math.random() &lt; 0.1</code> triggers <code>"idle"</code> (max 1 per second globally).</td>
                <td>Animated glancing/orbiting eyes.<br>SFX: None.</td>
              </tr>
            </tbody>
          </table>
        </div>

        <details style="margin:12px 0;">
          <summary style="cursor:pointer;font-weight:600;color:#7dd3fc;padding:8px 12px;background:#0d1526;border:1px solid #1e2d4a;border-radius:8px;">Expand All 15 Per-Building Cue Placement Offsets from <code>DefineSprite 2204</code> (saved in <code>building_cue_data.json</code>)</summary>
          <div class="table-wrap" style="margin-top:8px;">
            <table>
              <thead>
                <tr><th>Building Frame</th><th>Sleep (<code>var_420</code> Top-Left)</th><th>Help! (<code>var_384</code> Offset)</th><th>Idle (<code>var_393</code>)</th><th>Notes</th></tr>
              </thead>
              <tbody>${cueOffsetsRows}</tbody>
            </table>
          </div>
        </details>

        <div class="walk-gallery">
          <figure class="thumb" data-lightbox="screenshots/45_l9_capture_radial.png" data-cap="Current Port L9: Top-right Zzz on open-eyed &amp; frozen 50 buildings; plain blinking red '!' on neutral 1">
            <img src="screenshots/45_l9_capture_radial.png" alt="Current port Zzz and exclamation mark" loading="lazy" />
            <figcaption>Current Port: Top-right Zzz (even frozen) &amp; red "!"</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="screenshots/49_overflow_1200_dblclick.png" data-cap="Current Port L7: Five top-right Zzz labels and one red '!' in sans-serif fallback">
            <img src="screenshots/49_overflow_1200_dblclick.png" alt="Current port L7 cues" loading="lazy" />
            <figcaption>Current Port L7: Rigid top-right Zzz &amp; "!"</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_cue_video_sleep.png" data-cap="Flash Gameplay: Neutral 5 with closed sleeping eyes and stylized drifting Zzz on top-left">
            <img src="reference/ref_cue_video_sleep.png" alt="Flash sleep gameplay still" loading="lazy" />
            <figcaption>Flash Ref Sleep: Closed eyes + top-left drifting Zzz</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_cue_video_help.png" data-cap="Flash Gameplay: Neutral 5 under attack shows wide scared eyes and top-right glossy 'Help!' comic bubble">
            <img src="reference/ref_cue_video_help.png" alt="Flash Help! gameplay still" loading="lazy" />
            <figcaption>Flash Ref Help!: Glossy top-right bubble + wide eyes</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_cue_video_arrr.png" data-cap="Flash Gameplay L75: Pirate Boss shows top-left wide 'ARRRRRRR!' comic bubble with boss_idle SFX">
            <img src="reference/ref_cue_video_arrr.png" alt="Flash Boss ARRRRRRR gameplay still" loading="lazy" />
            <figcaption>Flash Ref Boss: Top-left wide "ARRRRRRR!" bubble</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_cue_sleep_frames.png" data-cap="SWF DefineSprite 1635: 60-frame looping staggered Zzz sprite sheet @ 35 fps">
            <img src="reference/ref_cue_sleep_frames.png" alt="SWF sleep frames 1635" loading="lazy" />
            <figcaption>SWF #1635: 60f Zzz fade &amp; drift cycle (35 fps)</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_cue_help_frames.png" data-cap="SWF DefineSprite 1645: 90-frame Help! bubble and text fade-in/out sprite sheet @ 35 fps">
            <img src="reference/ref_cue_help_frames.png" alt="SWF help frames 1645" loading="lazy" />
            <figcaption>SWF #1645: 90f Help! bubble sequence (35 fps)</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_cue_boss_arrr_frames.png" data-cap="SWF DefineSprite 2201: 90-frame Pirate Boss ARRRRRRR! bubble and sliding text @ 35 fps">
            <img src="reference/ref_cue_boss_arrr_frames.png" alt="SWF boss arrr frames 2201" loading="lazy" />
            <figcaption>SWF #2201: 90f Boss ARRRRRRR! sequence (35 fps)</figcaption>
          </figure>
          <figure class="thumb" data-lightbox="reference/ref_cue_idle_eyes_frames.png" data-cap="SWF DefineSprite 1653: 40-frame non-boss silent eye-glance animation @ 35 fps">
            <img src="reference/ref_cue_idle_eyes_frames.png" alt="SWF idle eyes frames 1653" loading="lazy" />
            <figcaption>SWF #1653: 40f non-boss glancing eyes (35 fps)</figcaption>
          </figure>
        </div>
      </article>
    </section>

    <section id="responsive-matrix" class="block">
      <h2 class="sec-title">5. Weird Screen Sizes &amp; 10-Viewport Scaling Matrix</h2>
      <div class="panel">
        <p>Every viewport below was driven at runtime with real computed bounding boxes in headless Chrome (<code>viewport_telemetry.json</code>). Red cells indicate touch targets below <code>44px</code>, aspect stretch above <code>10%</code>, active overlaps, or off-screen clipping.</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Viewport</th><th>WorldScale</th><th>Title Min Btn</th><th>Story 1 Distortion</th><th>Level Grid</th>
                <th>ALL vs Strip</th><th>Skip Tutorial</th><th>Info_mc Scale</th><th>L9 Bubble Collision</th><th>Pause Skip H</th>
              </tr>
            </thead>
            <tbody>${viewportRows}</tbody>
          </table>
        </div>
      </div>
      <div class="vp-gallery">${vpScreenshots}</div>
    </section>

    <section id="fonts-audit" class="block">
      <h2 class="sec-title">6. Font, Glyph Subset &amp; Typography Audit</h2>
      <div class="panel">
        <p>Binary inspection of <code>public/assets/fonts/*.ttf</code> against <code>decompiled/</code> Flash fonts confirms two separate breaks: (1) numeric-only Calibri subsets are bound to prose classes, forcing mixed fallback rendering, and (2) <code>index.html</code> suppresses fallback text (<code>font-display: block</code>) and suppresses oblique styling (<code>font-synthesis: none</code>).</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Webfont Asset</th><th>Size</th><th>SWF Origin</th><th>Glyph Count / Range</th><th>ASCII Letters?</th><th>Current Status</th></tr>
            </thead>
            <tbody>${pubFonts}
              <tr>
                <td><code>${esc(unexp.path.split('/').pop())}</code> (Unexported)</td>
                <td>${unexp.size_bytes.toLocaleString()} B</td>
                <td>SWF fid ${unexp.swf_font_id}</td>
                <td>${unexp.cmap_mapped_non_empty_count} non-empty glyphs</td>
                <td class="warn">Subset (Tutorial letters)</td>
                <td>Used by all 64 Flash tutorial DefineText tags; never exported to <code>public/assets/fonts/</code></td>
              </tr>
            </tbody>
          </table>
        </div>
        <ul>
          <li><strong>Prose broken by 11-glyph <code>JellyCalibriBold.ttf</code>:</strong> <code>.jg-tutorial-text</code> (<code>styles.css:1494</code>), <code>.jg-tutorial-bubble</code> (<code>styles.css:1547</code>), <code>.jg-ach-label</code>, <code>.jg-ach-card</code>, <code>.jg-ending-row</code>, <code>.jg-fps-pill</code>, and canvas <code>stateText</code> (<code>worldRenderer.ts:454,840</code> rendering <code>!</code> and <code>Zzz</code>).</li>
          <li><strong>Prose broken by 11-glyph <code>JellyCalibriReg.ttf</code>:</strong> <code>.jg-ending-sub</code> (<code>styles.css:684</code>) and Portrait Guard body paragraph (<code>styles.css:1455</code>).</li>
        </ul>
      </div>
    </section>

    <section id="issue-catalog" class="block">
      <h2 class="sec-title">7. Master Issue Catalog</h2>
      <div class="filter-bar">
        <div class="chip-group" data-filter-type="sev">
          <button class="chip active" data-val="all">All Severities (${ISSUES.length})</button>
          <button class="chip" data-val="Critical">Critical (${sevCounts.Critical})</button>
          <button class="chip" data-val="High">High (${sevCounts.High})</button>
          <button class="chip" data-val="Medium">Medium (${sevCounts.Medium})</button>
          <button class="chip" data-val="Low">Low (${sevCounts.Low})</button>
        </div>
        <div class="chip-group" data-filter-type="cat">
          <button class="chip active" data-val="all">All Categories</button>
          <button class="chip" data-val="Gameplay">Gameplay</button>
          <button class="chip" data-val="Tutorials">Tutorials</button>
          <button class="chip" data-val="Responsive">Responsive</button>
          <button class="chip" data-val="Typography">Typography</button>
          <button class="chip" data-val="HUD &amp; Modals">HUD &amp; Modals</button>
          <button class="chip" data-val="Assets &amp; Parity">Assets &amp; Parity</button>
        </div>
        <input id="issue-search" class="search-box" type="search" placeholder="Search issues, files, levels..." />
        <span id="issue-count" class="count-pill">Showing ${ISSUES.length} of ${ISSUES.length}</span>
      </div>
      <div id="issues-list">${issueCardsHtml}</div>
    </section>

    <section id="code-fixes" class="block">
      <h2 class="sec-title">8. Concrete Solutions &amp; Copy-Pasteable Code Fixes</h2>

      <div class="code-hdr"><span>Fix A: Multi-bubble splitting for &gt;999 sends (<code>src/game/simulation.ts</code>)</span><button class="copy-btn">Copy</button></div>
      <pre>const MAX_BUBBLE_JELLIES = 999;

private spawnSplitPackets(source: Building, target: Building, totalAmount: number): void {
  let remaining = Math.min(Math.round(totalAmount), source.n);
  let waveIndex = 0;
  while (remaining &gt; 0) {
    const chunk = Math.min(remaining, MAX_BUBBLE_JELLIES);
    source.n -= chunk;
    remaining -= chunk;
    this.spawnSingleUnit(source, target, chunk, waveIndex * 0.14);
    waveIndex++;
  }
}

sendTroops(source: Building, target: Building, fraction: number): boolean {
  if (!this.canSend(source, target)) return false;
  const totalAmount = Math.round(source.n * fraction);
  if (totalAmount &lt;= 0) return false;
  this.spawnSplitPackets(source, target, totalAmount);
  return true;
}

mergeOrSendRemaining(source: Building, target: Building, activeUnit: Unit | null): boolean {
  if (!this.canSend(source, target) || source.n &lt;= 0) return false;
  let remaining = source.n;
  if (activeUnit &amp;&amp; activeUnit.targetId === target.id &amp;&amp; activeUnit.n &lt; MAX_BUBBLE_JELLIES) {
    const headroom = MAX_BUBBLE_JELLIES - activeUnit.n;
    const add = Math.min(remaining, headroom);
    activeUnit.n += add;
    source.n -= add;
    remaining -= add;
  }
  if (remaining &gt; 0) {
    this.spawnSplitPackets(source, target, remaining);
  }
  return true;
}

// Expected unit-test invariants:
// 1. sendTroops(src=2500, dst, 1.0) spawns 3 packets [999, 999, 502]; src.n === 0; total === 2500.
// 2. mergeOrSendRemaining after first 50% click on src=2500 tops up or spawns [999, 999, 502]; 0 lost jellies.
// 3. sendTroops(src=1200, dst, 1.0) spawns 2 packets [999, 201]; src.n === 0; total === 1200.</pre>

      <div class="code-hdr"><span>Fix B: Full-screen Level Picker + Two-Step Touchscreen Map Preview (<code>src/ui/hud.ts</code>)</span><button class="copy-btn">Copy</button></div>
      <pre>// Pointer-aware level tile preview supporting Desktop hover AND Touchscreen tap-to-preview
private previewedLevelId = 'l1';
private touchArmedLevelId: string | null = null;

private bindLevelTileEvents(gridEl: HTMLElement, playCtaBtn: HTMLButtonElement): void {
  gridEl.addEventListener('pointerover', (e) =&gt; {
    if ((e as PointerEvent).pointerType !== 'mouse') return;
    const card = (e.target as Element).closest('.jg-ls-tile') as HTMLElement | null;
    if (card?.dataset.lid) this.showRealMapPreview(card.dataset.lid);
  });

  gridEl.addEventListener('pointerout', (e) =&gt; {
    if ((e as PointerEvent).pointerType !== 'mouse') return;
    if (!gridEl.contains(e.relatedTarget as Node)) {
      this.schedulePreviewRevert(this.previewedLevelId, 1000);
    }
  });

  gridEl.addEventListener('click', (e) =&gt; {
    const card = (e.target as Element).closest('.jg-ls-tile') as HTMLElement | null;
    if (!card?.dataset.lid) return;
    const lid = card.dataset.lid;
    const unlocked = card.dataset.unlocked === '1';
    const isCoarse = window.matchMedia('(pointer: coarse)').matches;

    if (!isCoarse) {
      if (unlocked) this.launchLevel(lid);
      else this.cb.onErrorSound?.();
      return;
    }

    // Touchscreen: Tap 1 previews real map + updates Play CTA; Tap 2 (or tapping Play/Preview) starts
    if (this.touchArmedLevelId !== lid) {
      this.touchArmedLevelId = lid;
      this.showRealMapPreview(lid);
      this.highlightArmedTile(gridEl, lid);
      playCtaBtn.textContent = unlocked ? \`Play Lvl \${lid.slice(1)}\` : \`Locked (Lvl \${lid.slice(1)})\`;
      playCtaBtn.disabled = !unlocked;
      return;
    }
    if (unlocked) this.launchLevel(lid);
    else this.cb.onErrorSound?.();
  });
}

private showRealMapPreview(levelId: string): void {
  const num = levelId.slice(1);
  const locked = Boolean(this.save && !this.save.isUnlocked(levelId));
  this.previewImgEl.src = \`./assets/previews/l\${num}.webp\`;
  this.previewImgEl.classList.toggle('is-locked', locked);
  this.previewLockOverlayEl.hidden = !locked;
}</pre>

      <div class="code-hdr"><span>Fix C: Flash Pause Card + Sliding Options Drawer (Music &amp; Sound only, zero Quality selector)</span><button class="copy-btn">Copy</button></div>
      <pre>&lt;!-- Render inside clean Flash Pause card (btn_pause.svg &amp; btn_quick_restart.svg on HUD corner) --&gt;
&lt;div class="jg-flash-pause-shell"&gt;
  &lt;div class="jg-flash-pause-card"&gt;
    &lt;h2 class="jg-pause-title"&gt;Pause&lt;/h2&gt;
    &lt;button class="jg-pause-link" data-act="resume"&gt;Resume&lt;/button&gt;
    &lt;button class="jg-pause-link" data-act="next-or-skip"&gt;\${nextOrSkipLabel}&lt;/button&gt;
    &lt;button class="jg-pause-link" data-act="achievements"&gt;Achievements&lt;/button&gt;
    &lt;button class="jg-pause-link" data-act="quit"&gt;Quit&lt;/button&gt;
  &lt;/div&gt;
  &lt;div class="jg-options-drawer \${optionsOpen ? 'open' : ''}"&gt;
    &lt;div class="jg-options-body"&gt;
      &lt;button class="jg-opt-pill" data-act="toggle-music"&gt;music &lt;span class="state"&gt;\${music ? 'on' : 'off'}&lt;/span&gt;&lt;/button&gt;
      &lt;button class="jg-opt-pill" data-act="toggle-sfx"&gt;sound &lt;span class="state"&gt;\${sfx ? 'on' : 'off'}&lt;/span&gt;&lt;/button&gt;
    &lt;/div&gt;
    &lt;button class="jg-options-tab" data-act="toggle-options"&gt;\${optionsOpen ? 'close ×' : 'options'}&lt;/button&gt;
  &lt;/div&gt;
&lt;/div&gt;</pre>

      <div class="code-hdr"><span>Fix D: Level 45 &amp; 75 Victory -&gt; EndScreen -&gt; Achievements Sequence + Remove Tutorial Hat Strip</span><button class="copy-btn">Copy</button></div>
      <pre>// 1) hud.ts: Show normal Victory rollup first; open EndScreen after user advances on L45 / L75
const isCampaignFinale = snap.levelId === 'l45' || snap.levelId === 'l75';
// In Victory PLAY NEXT / Quit handler:
if (isCampaignFinale) {
  this.openEndScreenModal(() =&gt; this.openAchievementsModal('levels'));
  return;
}

// 2) Credits modal link (src/ui/hud.ts)
&lt;a class="jg-credits-link" href="https://ashcx.github.io" target="_blank" rel="noopener noreferrer"&gt;https://ashcx.github.io&lt;/a&gt;

// 3) Remove tutorial hat suppression (src/ui/tutorialController.ts:73 &amp; src/main.ts:255)
// Keep playerHat active across all 75 levels and all building types; only suppress during passive story demo if desired:
sim.setPlayerHat(lvl.id === 'story' ? '' : playerHat);</pre>

      <div class="code-hdr"><span>Fix E: Proportional UI scale, root-scoped tutorial height, bubble clearance &amp; Info_mc scaling</span><button class="copy-btn">Copy</button></div>
      <pre>/* hud.ts resize pass */
const uiScale = Math.max(0.75, Math.min(2.0, this.renderer.worldScale));
this.root.style.setProperty('--jg-ui-scale', uiScale.toFixed(3));
const stripH = this.tutorialStripVisible ? this.tutorialStripEl.getBoundingClientRect().height : 0;
this.root.style.setProperty('--jg-tut-h', \`\${stripH}px\`);

/* styles.css */
.jg-tutorial-skip {
  position: fixed;
  right: max(18px, env(safe-area-inset-right));
  bottom: calc(var(--jg-tut-h, 0px) + 12px);
  z-index: 30;
}
.jg-hud.has-tutorial .jg-all-btn { bottom: calc(var(--jg-tut-h, 0px) + 14px); }
.jg-power-bar {
  width: min(76vw, calc(440px * var(--jg-ui-scale, 1)));
  min-height: calc(20px * max(0.9, var(--jg-ui-scale, 1)));
}

/* Info_mc dynamic scale &amp; null-highlight fallback */
const cardScale = Math.max(0.85, this.renderer.worldScale);
const upgradeCost = this.sim.getUpgradeCost(b.type, b.level + 1);
const showUpgrade = this.sim.upgradeExists(b) &amp;&amp; upgradeCost &lt; 10000;
if (!target) {
  this.bubbleEl.textContent = text;
  this.bubbleEl.style.left = '50%';
  this.bubbleEl.style.top = '72px';
  this.bubbleEl.hidden = false;
}</pre>

      <div class="code-hdr"><span>Fix F: Aspect-preserving 4:3 Story Stage, sandboxUnlock default &amp; Font Pipeline</span><button class="copy-btn">Copy</button></div>
      <pre>/* Story stage locked to 4:3 */
.jg-story-stage {
  position: relative;
  width: min(100vw, calc(100vh * 4 / 3));
  height: min(100vh, calc(100vw * 3 / 4));
  margin: auto;
  overflow: hidden;
  background: #000;
}
/* save.ts line 76 */
sandboxUnlock: new URLSearchParams(window.location.search).get('unlockAll') === '1',

/* index.html: use font-display: swap and export 588_Komika Display.ttf for tutorials */
@font-face {
  font-family: 'KomikaDisplay';
  src: url('/assets/fonts/KomikaDisplay.ttf') format('truetype');
  font-display: swap;
}</pre>

      <div class="code-hdr"><span>Fix G: 1-to-1 Flash Building Cues, Speech Bubbles &amp; Audio (<code>scripts/prepare_assets.py</code>, <code>simulation.ts</code>, <code>audio.ts</code>, <code>worldRenderer.ts</code>)</span><button class="copy-btn">Copy</button></div>
      <pre>// 1) scripts/prepare_assets.py: export vector SVG parts + copy building_cue_data.json -&gt; src/data/building_cues.json
//    - public/assets/cues/sleep_z.svg       (DefineSprite_1635 frame 1 -> 1f wrapper #1634 / shape #1633)
//    - public/assets/cues/help_bubble.svg   (DefineSprite_1645 bubble 1f wrapper #1642 / shape #1641)
//    - public/assets/cues/help_text.svg     (DefineSprite_1645 text 1f wrapper #1644 / shape #1643)
//    - public/assets/cues/boss_bubble.svg   (DefineSprite_2201 bubble 1f wrapper #2198 / shape #2197)
//    - public/assets/cues/boss_text.svg     (DefineSprite_2201 text 1f wrapper #2200 / shape #2199)
//    - public/assets/cues/idle_pupil.svg    (DefineSprite_1652 / DefineShape_1651 single pupil; placed twice in #1653, once in fort/lab)
//    - Per-building _sleep &amp; _help eye overlays extracted from DefineSprite_2204_Building_mc_get%20/{frame}.svg
//      using the _sleep and _help frame numbers in building_cue_data.json (3.svg, 5.svg..125.svg; boss_l0 has no _sleep, 134.svg reuses #2190)

// 2) src/game/types.ts + simulation.ts + ai.ts + audio.ts
// Add 'building_help' to SimEvent['type']; attach buildingId to 'boss_idle' (ai.ts:1008,1018) and 'fort_shoot' (simulation.ts:686)
// Inside simulation.ts unit dispatch (sendTroops / spawnSplitPackets):
if (source.owner !== target.owner &amp;&amp; !target.frozen &amp;&amp; chunk &gt; buildingStrength(target, 5) * 0.9) {
  this.events.push({ type: 'building_help', buildingId: target.id, x: target.x, y: target.y });
}
// Inside SoundManager.handleSimEvent (src/game/audio.ts:316):
case 'building_help':
  this.play(Math.random() &lt; 0.5 ? 'building_help1' : 'building_help2', 0.6);
  break;

// 3) src/render/worldRenderer.ts: 1-to-1 Flash strictly-greater priority machine (35 fps)
// IMPORTANT: Delete lines 829-833 (view.lastSeenN !== b.n resetting idleSince), otherwise producing non-neutral
// buildings reset idleSince continuously and never reach &gt; 5.0s for ambient idle (only state changes stamp idleSince)!
const CUE_PRIORITY = [
  '', 'sleep', 'idle', 'rejoice', 'over', 'help', 'shoot', 'fight', 'superweapon', 'barracks', 'fort', 'lab', 'upgrade',
] as const;
type CueState = (typeof CUE_PRIORITY)[number];

function setBuildingCue(view: BuildingNodeView, b: BuildingEntity, next: CueState, forced = false, now: number): void {
  if (b.frozen &amp;&amp; !forced) return;
  if (forced || CUE_PRIORITY.indexOf(next) &gt; CUE_PRIORITY.indexOf(view.cueState)) {
    view.cueState = next;
    view.cueStart = now;
  }
  view.idleSince = now; // matches class_125.as:335 var_399 = getTimer()
}

// On processEvents():
// - 'fort_shoot' &amp;&amp; ev.buildingId -&gt; if (view.cueState === 'sleep') setBuildingCue(view, b, '', true, animTime);
// - 'building_help' &amp;&amp; ev.buildingId -&gt; setBuildingCue(view, b, 'help', false, animTime);
// - 'boss_idle' &amp;&amp; ev.buildingId -&gt; setBuildingCue(view, b, 'idle', false, animTime);

// On 1.0s poll (matching class_128.as:100-128 &amp; 5.0s idle threshold, removing Quality coupling):
let playedAmbientIdle = false;
for (const b of this.sim.buildings) {
  const view = this.buildingViews.get(b.id);
  if (!view || b.frozen) {
    if (view &amp;&amp; view.cueState !== '') setBuildingCue(view, b, '', true, this.animTime);
    continue;
  }
  // Auto-expire 90f (90/35 = 2.571s) 'help'/'boss_l0 idle' and 40f (40/35 = 1.143s) non-boss 'idle'
  if (this.animTime - view.idleSince &gt; 5.0) {
    if (b.owner === 'neutral' &amp;&amp; b.type !== 'boss') {
      setBuildingCue(view, b, 'sleep', false, this.animTime);
    } else if (!playedAmbientIdle &amp;&amp; b.n &lt;= b.capacity &amp;&amp; Math.random() &lt; 0.1 &amp;&amp; (b.type !== 'boss' || b.owner !== 'blue')) {
      setBuildingCue(view, b, 'idle', false, this.animTime);
      playedAmbientIdle = true;
    }
  }
}

// Per-frame 35 fps sprite placement + scale/flip transforms from building_cues.json:
// - 'sleep':     loop f=(dtFrames % 60); Z1/Z2 staggered 30f drift (-6.05,-3.15) -&gt; (-25.8,-19.4), scale 0.5926 -&gt; 0.9375, alpha 1 -&gt; 0; _sleep eyes
// - 'help':      f=1..90; bubble (hx + 16.65, hy - 7.0) scale (0.2333,0.3694) -&gt; (1,1) &amp; alpha f1..10 / f86..90; text (hx + 25.05, hy - 29.65) f7..85
// - 'boss idle': f=1..90; parent (55.7,-24.75) + bubble (-80.2,8.9) MUST keep sx &lt; 0 flip (-0.1707,0.4609) -&gt; (-1.1389,1.1389);
//                text slides (-109.1,-1.65) -&gt; (-122.35,-5.15) &amp; scales 0.4778 -&gt; 1.127 f6..10</pre>
    </section>

    <section id="roadmap" class="block">
      <h2 class="sec-title">9. Prioritized 3-Wave Polish Roadmap</h2>
      <div class="waves">
        <div class="wave">
          <h3>Wave 1: Non-Gameplay UI Redesign &amp; Critical Bugs</h3>
          <ul>
            <li>Implement multi-bubble splitting (<code>&lt;=999</code> per packet) + overflow-safe merge in <code>simulation.ts</code> (ISS-01).</li>
            <li>Rebuild full-screen <code>LevelScreen</code> (<code>5x3</code> grid, real <code>l1..l75</code> map previews, mouse hover + two-step touch preview UX, Easy/Normal/Hard labels, Score/Sound/Music, Achievements &amp; Hats buttons, <code>Menu</code>/<code>Play</code> grass bar) + flip <code>sandboxUnlock: false</code> (ISS-12, ISS-06).</li>
            <li>Rebuild Pause panel to Flash style with sliding <code>options</code> drawer (<code>Music</code> &amp; <code>Sound</code> only, no <code>Quality</code> row, no <code>Restart</code>/<code>UNLOCK ALL</code>) and wire <code>btn_pause.svg</code> / <code>btn_quick_restart.svg</code> (ISS-11).</li>
            <li>Implement L45 / L75 Victory rollup -&gt; <code>Victory!</code> splash -&gt; 16-icon <code>Total information</code> <code>EndScreen</code> -&gt; follow-on Achievements modal (ISS-20).</li>
            <li>Fix <code>--jg-tut-h</code> scoping, <code>ALL</code> strip overlap, bubble clearance, and null-highlight prompts (ISS-02, ISS-03, ISS-05, ISS-13).</li>
          </ul>
        </div>
        <div class="wave">
          <h3>Wave 2: Start Page, Hats Carousel, Scaling &amp; Alignment</h3>
          <ul>
            <li>Clean Start Page full-bleed framing, remove <code>GAMES1.COM</code>, <code>More games</code>, and Start top-right <code>Hats</code>, resize Audio &gt;=44px, and update Credits with single border + <code>https://ashcx.github.io</code> (ISS-14).</li>
            <li>Lock Story into 4:3 stage, fix Card 0, add click-to-advance (ISS-04).</li>
            <li>Rebuild Hats as Flash filmstrip carousel &amp; Achievements as 3x3 comic grid; stop stripping hats in tutorials (ISS-19, ISS-21).</li>
            <li>Replicate 1-to-1 Flash building cues and speech bubbles (DefineSprite 1635 Zzz + closed eyes, 1645 Help! + building_help1/2 SFX, 2201 Boss ARRRRRRR!, 40f idle eye glances, strictly-greater priority machine, and !b.frozen guard) (ISS-22).</li>
            <li>Wire unified <code>--jg-ui-scale</code>, fix <code>Info_mc</code> scaling/centering, and hide sentinel <code>10000</code> Upgrade buttons (ISS-08, ISS-09, ISS-10).</li>
          </ul>
        </div>
        <div class="wave">
          <h3>Wave 3: Typography, Modals &amp; Responsive Polish</h3>
          <ul>
            <li>Export <code>588_Komika Display.ttf</code> for tutorials, stop binding 11-glyph Calibri to prose, and switch to <code>font-display: swap</code> (ISS-07, ISS-15).</li>
            <li>Align Victory/Defeat modal spacing dynamically when <code>Skip Level</code> is hidden (ISS-16).</li>
            <li>Add Flash polaroid/stat callouts in L1/L3/L5/L8 tutorials and extend portrait water canvas background cleanly (ISS-13, ISS-17, ISS-18).</li>
          </ul>
        </div>
      </div>
    </section>
  </main>
</div>

<div id="lightbox" class="lightbox" role="dialog" aria-modal="true" aria-label="Screenshot Zoom">
  <div class="lb-box">
    <img id="lb-img" src="" alt="" />
    <div class="lb-bar">
      <span id="lb-cap"></span>
      <div class="lb-actions">
        <button id="lb-prev" class="lb-btn">Prev</button>
        <button id="lb-next" class="lb-btn">Next</button>
        <button id="lb-close" class="lb-btn">Close (Esc)</button>
      </div>
    </div>
  </div>
</div>

<script>
  let activeSev = 'all';
  let activeCat = 'all';
  let query = '';
  const cards = Array.from(document.querySelectorAll('.issue-card'));
  const countEl = document.getElementById('issue-count');

  function applyFilters() {
    let shown = 0;
    for (const c of cards) {
      const okSev = activeSev === 'all' || c.dataset.sev === activeSev;
      const okCat = activeCat === 'all' || c.dataset.cat === activeCat;
      const okSearch = !query || (c.dataset.search || '').includes(query);
      const vis = okSev && okCat && okSearch;
      c.classList.toggle('hidden', !vis);
      if (vis) shown++;
    }
    countEl.textContent = \`Showing \${shown} of \${cards.length}\`;
  }

  document.querySelectorAll('.chip-group').forEach((grp) => {
    grp.addEventListener('click', (e) => {
      const btn = e.target.closest('.chip');
      if (!btn) return;
      grp.querySelectorAll('.chip').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      if (grp.dataset.filterType === 'sev') activeSev = btn.dataset.val;
      if (grp.dataset.filterType === 'cat') activeCat = btn.dataset.val;
      applyFilters();
    });
  });

  document.getElementById('issue-search').addEventListener('input', (e) => {
    query = e.target.value.trim().toLowerCase();
    applyFilters();
  });

  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const pre = btn.closest('.code-hdr')?.nextElementSibling;
      if (!pre) return;
      await navigator.clipboard?.writeText(pre.textContent || '');
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = 'Copy'; }, 1200);
    });
  });

  const thumbs = Array.from(document.querySelectorAll('.thumb[data-lightbox]'));
  const lb = document.getElementById('lightbox');
  const lbImg = document.getElementById('lb-img');
  const lbCap = document.getElementById('lb-cap');
  let lbIndex = 0;

  function openLb(idx) {
    lbIndex = (idx + thumbs.length) % thumbs.length;
    const t = thumbs[lbIndex];
    lbImg.src = t.dataset.lightbox;
    lbCap.textContent = t.dataset.cap || '';
    lb.classList.add('open');
  }
  function closeLb() {
    lb.classList.remove('open');
  }

  thumbs.forEach((t, idx) => t.addEventListener('click', () => openLb(idx)));
  document.getElementById('lb-prev').addEventListener('click', () => openLb(lbIndex - 1));
  document.getElementById('lb-next').addEventListener('click', () => openLb(lbIndex + 1));
  document.getElementById('lb-close').addEventListener('click', closeLb);
  lb.addEventListener('click', (e) => { if (e.target === lb) closeLb(); });
  document.addEventListener('keydown', (e) => {
    if (!lb.classList.contains('open')) return;
    if (e.key === 'Escape') closeLb();
    if (e.key === 'ArrowRight') openLb(lbIndex + 1);
    if (e.key === 'ArrowLeft') openLb(lbIndex - 1);
  });
</script>
</body>
</html>
`;

// Verify zero missing image files referenced anywhere in HTML
const imgRefs = Array.from(html.matchAll(/(?:src|data-lightbox)="([^"]+\.png)"/g)).map((m) => m[1]);
const missing = [...new Set(imgRefs)].filter((rel) => !fs.existsSync(path.join(REPORT_DIR, rel)));
if (missing.length > 0) {
  throw new Error(`Missing image files referenced in HTML: ${missing.join(', ')}`);
}
if (html.includes('\u2014') || /&mdash;|&#8212;|&#x2014;/i.test(html)) {
  throw new Error('Em dash found in HTML output (violates unslop rule)');
}
const hypeMatch = html.match(/\b(delve|tapestry|seamless|seamlessly|elevate|robust|game-changer|comprehensive)\b/i);
if (hypeMatch) {
  throw new Error(`Unslop hype word found in HTML output: ${hypeMatch[0]}`);
}

fs.writeFileSync(OUT_HTML, html, 'utf8');
console.log(`Generated ${OUT_HTML} (${Buffer.byteLength(html)} bytes, ${ISSUES.length} issues, ${[...new Set(imgRefs)].length} unique verified PNG links)`);
