# Sprint 5 T1 extraction spike

Method: ffdec 26.6.0 (portable JRE in /tmp, no sudo available) `-export text` for all
177 DefineText/DefineEditText strings by character id, `-dumpSWF` for per-frame
display lists (PlaceObject char/depth/name, FrameLabel), and targeted
`-format sprite:png -selectid/-select` frame renders for art decisions.
Cross-checks against `reference_videos/Jelly Go 1-75 complete walkthrough.mp4`
frames read directly: l1 at 5s, l2 at 20-45s, l8 at 225s, l9 at 240-270s,
l10 at 300s. Extracted DefineText strings match the video strip/bubble text
word for word on l1 and l8 (see below).

## Frozen format (`src/data/tutorials.json`)

Top level keys are exactly the 8 tutorial levels. Each level:
`{stripMouse: string[], stripTouch: string[], steps: Step[]}`.
`stripMouse[i]`/`stripTouch[i]` is the bottom-strip paragraph for strip frame i
(clamped to last); a step's optional `stripFrame` selects it.
Step: `{id, textMouse, textTouch, trigger, highlight, lockSelection, stripFrame?, completeSound}`.
Empty text means the original step has no bubble text (documented per level).

Highlight predicates (controller resolves to a building or null):
`first-blue-producer` (first blue house/barracks in level order),
`first-enemy` (first red building), `nearest-neutral` (neutral nearest the first
blue producer), `first-blue-lab`, `first-enemy-fort`, `nearest-enemy-fort`
(nearest enemy fort to the first blue lab), `strongest-enemy` (enemy building
with max jellies), `house-position-N` (Nth blue building in level order, AS3
l10 `typeByPosition = [lab, fort, barracks]`), `first-upgradable-blue`.

Trigger predicates (polled each frame against sim + input state):
`selected:<hl>`, `selected-or-chained:<hl>` (selectedIds or active chain),
`sent-to:<hl>` (input dispatch observed targeting hl),
`sent-full-to-enemy` (dispatch with fraction 1 to an enemy building),
`captured-neutral`, `any-blue-has-jellies`, `selected-all-producers`,
`has-upgradable:<hl>` (sim.canUpgrade), `upgraded:<hl>` (level increased since
step entry), `upgraded:any-blue` (sim.upgrades > 0),
`blue-jelly-sum-greater-than-enemy` (AS3 method_155),
`enemy-fort-fired` (fort_shoot event from a non-blue faction),
`lab-hover-or-selected:<hl>`, `lab-charging:<hl>`, `lab-loaded:<hl>`,
`lab-jellies-at-least:<hl>:<n>`, `lab-level-at-least:<hl>:<n>`,
`weapon-used:<freeze|infect|capture>` (weapon_fired event, blue owner),
`transformed:<barracks|fort|lab>` (initial blue house changed type),
`no-empty-blue-buildings` (AS3 getEmptyBuildings(0.01) == 0),
`level-complete` (sim.status != playing).

Touch variants: the SWF has a single text set (no separate touch strings).
Where the extracted text names a mouse-only gesture, `textTouch` is a
documented adaptation (click -> tap/drag, double-click -> tap twice,
SPACE -> ALL button, hover handled by select). All other steps share text.

## Per-level extraction (cids from levels.json tutorialCid)

### l1 — clip 612 (Tutorial0), tutor 586, actions 609, text 611
- strip[0] (610): "Send jellies from your building to the enemy building to capture it."
- actions f1 (589): "select your building" (bubble with arrow, video t5s confirms)
- actions f2 inset (598, sprite 600): "click to capture"
- actions f3 label `good` (sprite 608): shape-baked "Good!" + thumbs-up (video l2 end shows it)
- Steps in json: select-building (selected-or-chained), send-to-enemy (sent-to).

### l2 — clip 683 (Tutorial1), actions 674, text 682
- strip[0] (675): "The more buildings you have, the more jellies they produce."
- strip[1] (677+678+680+681): "Press SPACE to select all your buildings. Double-click to send all your jellies. To deselect your buildings click outside." (video t20s confirms wording/order)
- actions f1 (621): "neutral building"; f2 inset (598): "click to capture";
  f4 inset (629): "buildings produce jellies"; f5 inset (651): "select all your buildings";
  f6 (655+657): "double-click" + "to send jellies"; f7 label `bad`; f8 label `good`.
- AS3 double-send check (method_153: actions `bad` if blue sum > 5 after a
  500ms recheck, else `good`) is represented by the sent-full trigger; the
  `bad` frame text is the same f6 bubble, so no separate step.

### l3 — clip 779 (Tutorial2), actions 768, text 778
- strip[0] (769): "The Barracks are most important buildings, because they produce new jellies for you. The higher the level of your barracks, the faster it produces jellies."
- strip[1] (776+777): "With each upgrade you increase the maximum capacity of your building. If the number of jellies exceeds the capacity of a building, jellies start to leave it."
- actions f1 (691): "You can upgrade this building for 5 jellies" (price_mc 695 text "price");
  f2 inset (697): "upgrade is available" — transient inset shown by method_194
  before the glow; not a separate step in json (merged into click-to-upgrade
  timing, same building/highlight/lock);
  f3 inset (704): "click to upgrade"; f4 label `production` (711 "production",
  756 clearance/levels diagram texts "Upgrades", "Level 1..5" inside sprite 764,
  not step text); f6 label `before_attack` (no text); f7 label `attack` inset
  (655+657): "double-click to send jellies"; f9 `bad`; f10 `good`.

### l4 — clip 801 (no symbol name; 1 frame placing actions_mc 800 only)
- No tutor_mc, no text_mc, no DefineText anywhere in the subtree (800 places
  shape 799 only). AS3 behavior is only the upgrade-arrow hover glow
  (class_118 l4 case) until upgradeCount == 5.
- json: one non-blocking step, empty texts, trigger upgraded:any-blue,
  highlight first-upgradable-blue. Brief T2 says complete after first upgrade.

### l5 — clip 851 (Tutorial3), actions 850, text 823
- strip[0] (808): "The Fort is a defensive building which fires on any enemy jellies within range. The higher a fort's level, the better its rate of fire and defense. It doesn't produce jellies and has to be reinforced against attacks."
- actions f1 (sprite 825, animation, no text); f2 (sprite 848, ~80-frame
  animation) inset diagram labels (830 "strong defense", 833 "low speed",
  846 "Strong Defense") — diagram labels on an animated fort inset, not an
  instructional bubble; recorded here, not used as step text.
- Steps: fort-threat (enemy-fort-fired), reinforce-fort (sent-to first enemy fort).

### l8 — clip 955 (Tutorial4), actions 954, text 920
- strip[0] (886+887): "The Lab is a special building which allows you to produce three types of weapons: The higher the level of a lab, the more types of weapons are available." (video t225s confirms; weapon icon labels 888 "freeze", 889 "infect", 890 "capture" are diagram labels inside text_mc)
- actions labels: start1 (922 "You can use superweapons to conquer your enemies"),
  click1 inset (924 "click to start charging"), charging1 (no DefineText;
  video t225s shows shape-baked bubble "charging..."), attack1 insets
  (931 "Now you can use the superweapon"; 935/936 freeze info panel
  "Freeze" / "Turns an enemy building into a neutral."), freeze1 inset
  (943 "click to freeze"), good (947 "Now try to freeze the second building"
  is inside f6 sprite 949 — AS3 goes to `good` on first weaponUsed; recorded,
  not a step), start2/click2/charging2/attack2 (951 "The weapon is ready")/
  freeze2 mirror step 1 for the second fort at AS3 level (controller follows
  AS3 addOnce: tutorial completes on first freeze).
- json charging step text "charging..." is a video transcription of
  shape-baked text (see unextracted rows).

### l9 — clip 1030 (unnamed; 1 frame placing actions_mc 1029 only, no strip/tutor)
- labels/texts: info_infect (964 "Upgrade your Lab to unlock the other superweapons",
  video t240s confirms), upgrade_infect (970 "click to upgrade"), add_jellies
  (974 "add jellies to the lab"), create_infect (978 "click to charge the weapon"),
  charging_infect insets (985 "Infect", 986 "An infected building loses one jelly per second."),
  select_infect (951 "The weapon is ready"), shoot_infect (no text),
  after_infect (no text), info_capture (1004 "Make the final upgrade"),
  upgrade_capture/create_capture (no text), charging_capture insets
  (1011 "Capture", 1013 "Allows you to capture a building with all its jellies."),
  select_capture (no text), shoot_capture (1022 "Shoot at the most strongest building"),
  after_capture (1026 "Now try to complete the level"), final (no text).
- json maps these 1:1; the charging_infect info panel text is folded into the
  charge-capture step pattern (info text shown while charging/bubbled).
  Infect info panel (985/986) is extracted but not a separate bubble step.

### l10 — clip 1087 (Tutorial5), actions 1063, text 1086
- strip[0] (1064): "The House can be transformed into three types of buildings :"
  (text_mc inset animation labels 1073 "Barracks", 1078 "Fort", 1083 "Lab"
  inside sprite 1085 — diagram labels, recorded).
- actions labels: start, barracks (1038 "transform into a Barracks"), fort
  (1043 "transform into a Fort"), lab (1048 "transform into a Lab"), fill
  (1056 "Forts and Labs need to be supported", video t300s confirms),
  good (1060 "Now the enemy can't stand a chance"), final.
- AS3 position order typeByPosition = [lab(22), fort(27), barracks(21)] by
  blue-building index; json steps follow lab -> fort -> barracks.

## Professor decision

tutor_mc is char 586 in every strip tutorial (81 frames: `default`,
`action1_start..end`, `action2_*`, `action3_*` at frames 2/30, 31/63, 64/81).
ffdec sprite PNG export converts cleanly (self-contained raster frames,
250x318, alpha correct — verified by reading frames 1/16/47/72).
Decision: extracted PNG frames shipped as
`public/assets/tutorial/professor-1.png` (frame 1, default),
`professor-2.png` (frame 16, action1 mid), `professor-3.png` (frame 72,
action3 mid). Strip background is the extracted blueprint panel char 563
frame 1 (`public/assets/tutorial/strip-blueprint.png`, 891x299, used as CSS
background-size cover). No frame failed to convert.

## Story decision

Story clip 2236 (`Story_mc`, class_129): frame `before` places 2222
(`PreStory_mc`, 711 frames — a pan across a 4-panel comic; the whole comic is
one shape 2205 in sprite 2206), frame `after` places 2235 (`AfterSort_mc`,
4 frames; inner sprite 2225 is one tight panel). There is no DefineText in
either subtree: all captions are shape-baked. Transcribed from ffdec frame
renders (frames 1/60/120/200/300/400/500/620 of 2222, frame 2 of 2235):

1. "Once upon a time / In the peaceful Jelly Kingdom" (caption under panel 1, the king in his kingdom)
2. (no text) red pirate invasion panel
3. "The Kingdom needs you!" (speech bubble, panel 3)
4. "I will crush you!!!" (speech bubble, panel 4)
5. after: "Nooooo!!!" (2235 gag panel)

Decision: ship extracted frames as card art (native rebuild cannot repaint
the comic): `public/assets/story/story-before-1.png` (2222 frame 120: panel 1
+ caption, includes black letterbox — CSS object-fit contain on black),
`story-before.png` (2222 frame 500: all 4 panels in 2x2, cards use CSS
background-position crops per panel), `story-after.png` (2225 frame 1).
Captions above are recorded here; cards display the baked-in caption art
(no duplicate native text).

## Menu and credits

MenuScreen char 113 (class_38) is a single frame of shape placements:
buttons start_btn (83), credits_btn (91), sponsor_btn (112, out of scope),
more_games_btn (87, out of scope), music_btn (99), sound_btn (107); labels
are shape-baked ("START", "Credits", "More games" — read from the frame
render). The JellyGo! logo is assembled from many small shapes (no single
logo sprite); characters are sprites 69 (blue jellies), 72 (red boss),
74 (blue cone), 66/63 (hats/mountains). Decision: title logo cropped from
the extracted menu frame with ffmpeg (`public/assets/ui/title-logo.png`,
445x165, crop 445:165:460:25 of the 941x707 frame) — clean edges, scales as
a normal img. Full menu frame rejected as backdrop: baked sponsor/more-games
buttons + fixed 4:3 crop would clip at 393px phone height.
Credits clip 130 (class_43): one DefineText (121) "Game was developed by";
the AVOX GAMES logo, www.avoxgames.com line, flask art and Close button are
shape art (read from frame render). Native credits panel rebuilds the line
as text; logo/flask art not converted (row below).

## Unextracted rows

| Item | Reason tried |
|---|---|
| l8 "charging..." bubble | No DefineText in actions charging frames; text is shape-baked glyphs in insets. Transcribed from reference video t225s and used as step text with that source noted. |
| "Good!" + thumbs-up bubble art (actions `good` frames, e.g. l1 sprite 608) | Shape-baked art inside animated inset sprites; no DefineText. Native rebuild shows the words "Good!" in the bubble; icon not extracted. |
| l5 inset diagram labels as step text | Extracted (830/833/846) but they are labels inside an 80-frame diagram animation, not an instruction; recorded above, empty bubble steps instead. |
| l3 production diagram texts (756-762) | Extracted; they label the production popup art, not a bubble instruction. |
| l3 "upgrade is available" as its own step | Extracted (697); AS3 shows it transiently inside method_194 timing (glow then 2s). Merged into the click-to-upgrade step (same highlight/lock/trigger building). |
| l9 infect info panel (985/986) as bubble | Extracted; AS3 shows it as an inset panel while charging_infect. Recorded; charge-capture step carries the analogous capture panel text. |
| Story captions as DefineText | None exist (shape-baked). Transcribed from frame renders (above) and shipped as baked art in card PNGs. |
| Menu button labels as text | Shape-baked glyphs in button sprites (no DefineText in 113 subtree). Read from frame render: START / Credits / More games. Native buttons use START and Credits labels. |
| Credits logo/flask art (130 shapes 122/125/129) | Shape art; native panel rebuilds "Game was developed by" + styled AVOX GAMES wordmark text. URL line is shape text (www.avoxgames.com, read from render), not a link (sponsor surface out of scope). |
| Professor action frames beyond 3 shipped | Frames convert cleanly; only 3 representative frames shipped (default + 2 action mids) for the idle swap loop. Remaining frames are morph intermediates. |
| l4 tutorial strip/bubble | None exists in clip 801 subtree (verified in dumpSWF: only shape 799). Empty-text glow step instead. |
| Strip inset photo-cards (l8 weapon icons, l10 building cards, l3 production popup) | Animated inset sprites with shape art; the strip keeps extracted text + blueprint motif only. Inset text labels transcribed above. |

## Verify

`python3 -c "import json; d=json.load(open('src/data/tutorials.json')); assert set(d)=={'l1','l2','l3','l4','l5','l8','l9','l10'}, set(d); print('tutorial levels ok')"`
