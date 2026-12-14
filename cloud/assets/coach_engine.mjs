// coach_engine.js: shared coaching logic for the web dashboard (inlined by
// export_static.py) and the iOS app (run via JavaScriptCore). Pure functions,
// no DOM. Input: the 'coach' block of the export; output: a view model.
var CoachEngine = (function () {
'use strict';
const STEADY_TYPES = ['Endurance', 'Long ride', 'Recovery', 'Tempo'];

function _iso(d) { return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
function _addDays(iso, n) { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return _iso(d); }
function _mondayOf(iso) { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return _iso(d); }
function _slH(h) { return _fmtH(Math.round(h * 60) * 60); }   // sleep hours as "7 h 12" (B92)
function _slD(h) { const m = Math.round(h * 60); return `${m < 0 ? '−' : '+'}${_fmtH(Math.abs(m) * 60)}`; }   // signed: "−25 min"
function _fmtH(s) { const t = Math.round(s / 60), h = Math.floor(t / 60), m = t % 60; return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`; }
const _DN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const _MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const _MNL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// style: undefined → "Wed 25 Nov", 'dm' → "25 Nov", 'dML' → "25 November", 'wd' → "Wed"
function _fmtDay(iso, style) {
  const d = new Date(iso + 'T12:00:00');
  if (style === 'dm') return `${d.getDate()} ${_MN[d.getMonth()]}`;
  if (style === 'dML') return `${d.getDate()} ${_MNL[d.getMonth()]}`;
  if (style === 'wd') return _DN[d.getDay()];
  return `${_DN[d.getDay()]} ${d.getDate()} ${_MN[d.getMonth()]}`;
}
function _median(arr) {
  const s = [...arr].sort((x, y) => x - y), n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}
function _pct(x) { return x == null ? '—' : Math.round(x * 100) + '%'; }
function _sgn(x, d = 1) { return (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(d); }

// ── Athlete feedback (from the iPhone app) ────────────────────────────────────
// c.feedback = [{id, created, type, date, …}], newest entry per key wins:
//   avail   {date, minutes}        time available that day (0 = none, null = clear)
//   pattern {days: {"1": 0, …}}    usual minutes per weekday (1 = Monday)
//   feel    {date, value, tags}    2 worse · 3 normal · 4 good · 5 great; tags: legs, stress, sleep, sore
//   sick    {date, value}          'neck' (cold above the neck) or 'body' (fever, chest, aches)
//   well    {date}                 feeling well again → gradual return
//   rpe     {activity, value}      how a session felt: 1 easy … 4 very hard, 5 couldn't finish
//   core    {value}                core / strength sessions per week (default 2)
//   strength {strength}            B93 strength profile: where, gym, gymDays, equip, dbMax, dbKind, kbKg, minutes, focus, exp, skip, days (see _spClean); value null = cleared
//   lthr    {value}                threshold HR in bpm (120–210), null = automatic (see _prefs)
//   (ftp_info: not feedback; the threshold estimate from the export, see _ftpInfo)
//   hrmode  {value}                'auto' | 'hr' (always heart rate) | 'power' (prefer power)
//   terms   {value}                'expert' (default) | 'plain': plain-language terms instead of TSS/CTL/ATL/TSB/ACWR/IF (B65, see _plainify)
//   style   {value}                'balanced' (default) | 'polarised' | 'sweetspot': training style (B80, see _styleKeys)
//   crunch  {value}                'on' | 'off' (default): time-crunched mode (B80)
//   rhythm  {value}                'auto' (default) | '2+1' | '3+1': build and recovery weeks (B81, see _rhythm)
//   venue   {venue}                {"1": 'auto' | 'indoor' | 'outdoor', …} per weekday (1 = Monday), newest entry wins as a whole;
//                                  a missing day is 'auto' = from your last 8 weeks of rides (B82, see _venueInfo)
// Season plan inputs (B59). Same id = same entry (newest wins); the same id with value null removes it:
//   block      {from, to, reason}  days with no training: reason holiday | travel | illness | other (1–60 days)
//   week_easy  {monday}            make that week a recovery week (races and taper stay as they are)
//   long_day   {weekday}           preferred long-ride day 1–7 (1 = Monday); weekday null = automatic (Saturday)
//   hours_week {monday?, hours}    hours available that week (0–40); without monday: the default for every week
//   move       {from, to}          move the session planned on `from` to `to` (same week, checked: see _userMoves)
//   skip       {date}              no session that day (the rest of the week is re-planned as for "no time")
const STRENGTH = ['Workout', 'WeightTraining', 'Crossfit', 'Pilates'];
// ── Core, strength and mobility content (B18) ─────────────────────────────────
// EXERCISES: one line each. mode 'reps' (tempo = seconds per rep) or 'time' (a hold in seconds);
// sides 2 = each side is done (the per-side count or hold is doubled in the time estimate).
const EXERCISES = {
  plank:             { name: 'Plank', focus: 'Core', equip: 'Bodyweight', mode: 'time', sides: 1,
                       cue: 'Elbows under the shoulders, body in one straight line; breathe out slowly.' },
  side_plank:        { name: 'Side plank', focus: 'Core', equip: 'Bodyweight', mode: 'time', sides: 2,
                       cue: 'Stack hips and feet, lift the hips off the mat, do not let the top hip sink.' },
  dead_bug:          { name: 'Dead bug', focus: 'Core', equip: 'Bodyweight', mode: 'reps', sides: 2, tempo: 4,
                       cue: 'Lower back stays on the floor; move the arm and the opposite leg slowly.' },
  bird_dog:          { name: 'Bird dog', focus: 'Core', equip: 'Bodyweight', mode: 'reps', sides: 2, tempo: 4,
                       cue: 'Reach long through the arm and the leg; keep the hips square.' },
  copenhagen:        { name: 'Copenhagen plank', focus: 'Adductors and core', equip: 'Bench or chair', mode: 'time', sides: 2,
                       cue: 'Top leg on the bench, hips lifted in one line; start on the knees if it is too hard.' },
  glute_bridge:      { name: 'Glute bridge', focus: 'Hips and glutes', equip: 'Bodyweight', mode: 'reps', sides: 1, tempo: 3,
                       cue: 'Drive through the heels, squeeze at the top, ribs down.' },
  single_leg_bridge: { name: 'Single-leg bridge', focus: 'Hips and glutes', equip: 'Bodyweight', mode: 'reps', sides: 2, tempo: 3,
                       cue: 'One foot on the floor, hips level; the lifted leg stays straight.' },
  clamshell:         { name: 'Clamshell', focus: 'Hips and glutes', equip: 'Mat, band optional', mode: 'reps', sides: 2, tempo: 2,
                       cue: 'Feet together, knees open without rolling the pelvis back.' },
  goblet_squat:      { name: 'Goblet squat', focus: 'Legs', equip: 'Dumbbell or kettlebell, or bodyweight', mode: 'reps', sides: 1, tempo: 3,
                       cue: 'Weight at the chest, sit down between the heels, knees track over the toes.' },
  split_squat:       { name: 'Split squat', focus: 'Legs', equip: 'Bodyweight', mode: 'reps', sides: 2, tempo: 3,
                       cue: 'Long stance, back knee drops straight down, front foot flat.' },
  bulgarian_split_squat: { name: 'Bulgarian split squat', focus: 'Legs', equip: 'Chair or bench, dumbbells optional', mode: 'reps', sides: 2, tempo: 3,
                       cue: 'Back foot on the bench, front shin upright, lower under control.' },
  step_up:           { name: 'Step-up', focus: 'Legs', equip: 'Step or stair, dumbbells optional', mode: 'reps', sides: 2, tempo: 3,
                       cue: 'Push through the whole front foot; do not push off the back leg.' },
  rdl_single:        { name: 'Single-leg RDL', focus: 'Hamstrings and glutes', equip: 'Dumbbell or kettlebell, or bodyweight', mode: 'reps', sides: 2, tempo: 4,
                       cue: 'Hinge at the hip, back flat, reach toward the floor; balance on the standing leg.' },
  hip_hinge:         { name: 'Hip hinge drill', focus: 'Hamstrings and glutes', equip: 'Dowel or broom handle', mode: 'reps', sides: 1, tempo: 3,
                       cue: 'Stick along the spine, push the hips back until the hamstrings pull.' },
  calf_raise:        { name: 'Single-leg calf raise', focus: 'Calves', equip: 'Step', mode: 'reps', sides: 2, tempo: 3,
                       cue: 'Full range: heel below the step, rise onto the ball of the foot, slow down.' },
  push_up:           { name: 'Push-up', focus: 'Upper body', equip: 'Bodyweight, or hands on a bench', mode: 'reps', sides: 1, tempo: 3,
                       cue: 'Body in one line, lower with the elbows at about 45 degrees.' },
  row:               { name: 'One-arm row', focus: 'Upper body', equip: 'Dumbbell, band or a full bag', mode: 'reps', sides: 2, tempo: 3,
                       cue: 'Pull the elbow to the hip, keep the torso still, squeeze the shoulder blade.' },
  hip_flexor:        { name: 'Hip flexor stretch', focus: 'Mobility', equip: 'Mat', mode: 'time', sides: 2,
                       cue: 'Kneeling lunge, tuck the pelvis and shift forward until the front of the hip opens.' },
  hip_switch:        { name: '90/90 hip switch', focus: 'Mobility', equip: 'Mat', mode: 'reps', sides: 1, tempo: 3,
                       cue: 'Sit with both knees at 90 degrees and switch sides without using your hands.' },
  thoracic_rotation: { name: 'Open book', focus: 'Mobility', equip: 'Mat', mode: 'reps', sides: 2, tempo: 3,
                       cue: 'Side lying, knees stacked; open the top arm to the back and follow it with your eyes.' },
  cat_cow:           { name: 'Cat-cow', focus: 'Mobility', equip: 'Mat', mode: 'reps', sides: 1, tempo: 4,
                       cue: 'Round and arch the spine slowly with the breath, moving through the whole spine.' },
};
// Progression step (0–2) for this week: one step per two weeks in a row with strength work (counted back from last
// week; a week without strength ends the run). The newest strength session rated in the last 10 days (RPE on the
// activity) nudges the next strength session: 1–2 easy → one step up, 4 very hard → one down, 5 couldn't finish → two down.
function _strStep(past, acts, today, FB) {
  let n = 0;
  for (const w of past) { if (n >= 8 || !(w.core > 0)) break; n++; }
  const base = Math.min(STR_MAX_STEP, Math.floor(n / 2));
  const last = acts.filter(a => a.kind === 'strength' && a.date >= _addDays(today, -10) && a.date <= today && FB.rpe[a.id] != null)
                   .sort((x, y) => y.date.localeCompare(x.date))[0];
  const v = last ? FB.rpe[last.id] : null;
  const nudge = v == null ? 0 : v <= 2 ? 1 : v === 4 ? -1 : v === 5 ? -2 : 0;
  const why = nudge ? `Your strength session on ${_fmtDay(last.date)} ${RPE[v]}: the next one is ${nudge > 0 ? 'a step harder' : 'a step easier'}.` : null;
  return { weeks: n, base, nudge, why, step: Math.max(0, Math.min(STR_MAX_STEP, base + nudge)) };
}
// Session templates. Items: [exercise, n, inc, sets?]: n = reps (per side where sides is 2) or seconds for a
// hold, inc = added per progression step (capped at two steps). Core: sets = rounds of the circuit. rest = seconds
// between sets; warm = seconds of easy movement before the session.
const STR_T = {
  CORE: { code: 'CORE', name: 'Core & stability', zone: 'Core', rest: 15, sets: 3, warm: 180,
          items: [['dead_bug', 6, 1], ['bird_dog', 8, 1], ['plank', 30, 5], ['side_plank', 20, 5],
                  ['glute_bridge', 12, 2], ['copenhagen', 15, 5]] },
  // base / off-season: heavier and progressive; build: the same moves, two sets (maintenance, once a week)
  STR:  { code: 'STR', name: 'Strength', zone: 'Strength', rest: 45, sets: 3, warm: 180,
          warmItems: [['clamshell', 10, 0, 1], ['single_leg_bridge', 8, 0, 1]],
          items: [['goblet_squat', 6, 1], ['rdl_single', 6, 1], ['bulgarian_split_squat', 6, 1], ['push_up', 8, 2],
                  ['row', 8, 2], ['calf_raise', 12, 3], ['plank', 40, 5, 2]] },
  MAINT: { code: 'STR', name: 'Strength maintenance', zone: 'Strength', rest: 45, sets: 2, warm: 180,
           warmItems: [['hip_hinge', 8, 0, 1]],
           items: [['split_squat', 8, 0], ['rdl_single', 6, 0], ['push_up', 8, 0], ['step_up', 8, 0],
                   ['row', 8, 0], ['calf_raise', 12, 0], ['plank', 30, 0, 1]] },
  // recovery week and the weeks around a race: mobility only
  MOB:  { code: 'MOB', name: 'Mobility', zone: 'Mobility', rest: 0, sets: 2, warm: 180,
          items: [['hip_flexor', 60, 0, 3], ['hip_switch', 8, 0, 3], ['thoracic_rotation', 8, 0, 3], ['cat_cow', 10, 0, 2]] },
};
// Progression: each strength block adds one step every two weeks in a row with strength work (max two steps); a
// recovery week is mobility only (the deload). The last rated strength session (RPE on the activity) nudges the next one.
const STR_MAX_STEP = 2;
// minutes of one session template at a progression step (the same estimate the engine uses everywhere)
function _strSess(kind, step = 0, opts = {}) {
  const T = STR_T[kind], sets0 = T.sets || 3;
  const st = Math.max(0, Math.min(STR_MAX_STEP, step));
  const E = id => EXERCISES[id];
  const line = (ex, n, sets, rest, warm) => {
    const e = E(ex);
    const per = e.mode === 'time' ? n * e.sides : n * e.sides * e.tempo;
    return { id: ex, name: e.name, focus: e.focus, equip: e.equip, cue: e.cue, sets,
             reps: e.mode === 'time' ? `${n} s${e.sides === 2 ? ' per side' : ''}` : `${n}${e.sides === 2 ? ' per side' : ''}`,
             dose: `${sets} × ${e.mode === 'time' ? `${n} s` : n}${e.sides === 2 ? ' per side' : ''}`,
             secs: sets * (per + rest), warm: !!warm };
  };
  // an item's own set count (warm-up drills, the finisher) wins; the others use the template's sets (core: rounds)
  const exs = (T.warmItems || []).map(([ex, n, , sets]) => line(ex, n, sets || 1, 0, true))
    .concat(T.items.map(([ex, n, inc, sets]) => line(ex, n + (inc || 0) * st, sets || sets0, T.rest)));
  const work = exs.reduce((x, e) => x + e.secs, 0);
  const secs = T.warm + work;
  const minutes = Math.round(secs / 60);
  return { code: T.code, name: T.name, zone: T.zone, minutes, dur: minutes, step: st,
           rounds: kind === 'CORE' ? sets0 : null, deload: kind === 'MOB' && !!opts.deload,
           maintenance: kind === 'MAINT', exercises: exs.map(({ secs: _s, ...rest }) => rest) };
}
// ── Strength profile and session model (B93) ──────────────────────────────────
// Setting 'strength' {strength: {where, gym, gymDays, equip, dbMax, dbKind, kbKg, minutes, focus, exp, skip, days}}: the
// newest entry wins as a whole (see _spClean; the Worker, the Mac inbox and the PHP receiver clean it the same way). The
// count stays the `core` setting. Without a profile the plan keeps the B18 templates above, unchanged (bodyweight, 2 a week).
// With one, every session is built from movement patterns for the equipment of that day (home, or the gym on gym days),
// the athlete's experience, focus, skip list and preferred length:
//   base:  strength in two steps (foundation for the first 3 weeks of a block: 2–3 × 12–15; then heavy: 3–4 × 4–6,
//          about 2 reps in reserve, long rests) up to twice a week, the rest core; power (jumps, swings) for experienced athletes
//   build: one short heavy maintenance session, the rest core;  recovery week: one deload session, the rest mobility;
//   peak, taper, race week and after a race: mobility only (as B18).
// Main lifts stay for 4 weeks (a block) and then rotate; core circuits keep their exercises for 3 weeks and change
// their format every week (no identical core session within 6 weeks). A rower adds an easy-row alternative to easy rides.
const SP_WHERE = ['home', 'gym', 'both'];
const SP_EQUIP = ['mat', 'band', 'miniband', 'dumbbells', 'kettlebell', 'barbell', 'bench', 'pullup', 'swissball', 'trx', 'box', 'roller', 'rower', 'bodyweight'];
const SP_FOCUS = ['core', 'strength', 'resilience', 'mobility', 'bone'];
const SP_EXP = ['none', 'some', 'experienced'];
const SP_MIN = [15, 30, 45, 60];
const SP_AREAS = ['overhead', 'deep_knee', 'floor', 'jumping', 'kneeling', 'spine_load', 'wrist'];
const SP_DB_KIND = ['adjustable', 'fixed'];
const SP_LABEL = {
  where: { home: 'Home', gym: 'Gym', both: 'Home and gym' },
  equip: { mat: 'Mat', band: 'Resistance bands', miniband: 'Mini bands', dumbbells: 'Dumbbells', kettlebell: 'Kettlebells', barbell: 'Barbell and rack',
           bench: 'Bench', pullup: 'Pull-up bar', swissball: 'Swiss ball', trx: 'Suspension trainer (TRX)', box: 'Step or box', roller: 'Foam roller',
           rower: 'Rowing machine', bodyweight: 'Bodyweight only' },
  focus: { core: 'Core and stability', strength: 'Strength for power', resilience: 'Injury resilience', mobility: 'Mobility', bone: 'Bone health' },
  exp: { none: 'New to weights', some: 'Some experience', experienced: 'Experienced' },
  areas: { overhead: 'Overhead', deep_knee: 'Deep knee bend', floor: 'Floor work', jumping: 'Jumping', kneeling: 'Kneeling',
           spine_load: 'Heavy load on the spine', wrist: 'Weight on the wrists' },
  dbKind: { adjustable: 'Adjustable', fixed: 'Fixed weights' },
};
const _spDays = v => Array.isArray(v) ? [...new Set(v.filter(d => Number.isInteger(d) && d >= 1 && d <= 7))].sort((a, b) => a - b) : [];
const _spKg = (v, lo, hi) => typeof v === 'number' && isFinite(v) && v >= lo && v <= hi ? Math.floor(v * 2 + 0.5) / 2 : null;
/** The strength profile as stored: unknown keys and values dropped; null = not an object (invalid). */
function _spClean(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const pick = (v, L) => (L.includes(v) ? v : null);
  const list = (v, L) => (Array.isArray(v) ? L.filter(x => v.includes(x)) : []);
  return {
    where: pick(p.where, SP_WHERE) || 'home', gym: p.gym === true, gymDays: _spDays(p.gymDays),
    equip: list(p.equip, SP_EQUIP), dbMax: _spKg(p.dbMax, 1, 80), dbKind: pick(p.dbKind, SP_DB_KIND),
    kbKg: Array.isArray(p.kbKg) ? [...new Set(p.kbKg.map(v => _spKg(v, 2, 48)).filter(v => v != null))].sort((a, b) => a - b).slice(0, 8) : [],
    minutes: SP_MIN.includes(p.minutes) ? p.minutes : null, focus: list(p.focus, SP_FOCUS), exp: pick(p.exp, SP_EXP) || 'some',
    skip: Array.isArray(p.skip) ? [...new Set(p.skip.filter(x => typeof x === 'string' && /^[a-z][a-z0-9_]{1,31}$/.test(x)))].slice(0, 40) : [],
    days: _spDays(p.days),
  };
}
// Library metadata for the B18 exercises (the templates above keep their own wording) and the new, equipment-tagged ones.
// pat = movement pattern; req = equipment needed ('a|b' any of, 'a+b' all of, '' = nothing beyond a chair, a stair or a
// bag); lvl 1–3 (none: up to 2, some and experienced: all; power moves: experienced, pogo hops also with the bone focus);
// areas = what the skip list can exclude; sub = substitution graph (neighbours); load: 'ext' needs a weight, 'opt' takes
// one when there is one (hold), 'bw' bodyweight. eq2 = the equipment line in the profile model where B18's says "or bodyweight".
const EX_META = {
  plank: { pat: 'anti_ext', lvl: 1, areas: ['floor'], sub: ['dead_bug', 'ball_rollout', 'trx_fallout'] },
  side_plank: { pat: 'anti_lat', lvl: 1, areas: ['floor'], sub: ['copenhagen', 'suitcase_carry'] },
  dead_bug: { pat: 'anti_ext', lvl: 1, areas: ['floor'], sub: ['plank', 'ball_rollout'] },
  bird_dog: { pat: 'anti_rot', lvl: 1, areas: ['floor', 'kneeling'], sub: ['pallof', 'shoulder_tap'] },
  copenhagen: { pat: 'anti_lat', lvl: 2, areas: ['floor'], sub: ['side_plank', 'suitcase_carry'] },
  glute_bridge: { pat: 'hinge', lvl: 1, areas: ['floor'], sub: ['single_leg_bridge', 'hip_thrust', 'kb_swing', 'db_rdl'] },
  single_leg_bridge: { pat: 'hinge', lvl: 1, uni: true, areas: ['floor'], sub: ['glute_bridge', 'ball_curl', 'rdl_single'] },
  clamshell: { pat: 'hip', lvl: 1, uni: true, areas: ['floor'], sub: ['band_walk'] },
  goblet_squat: { pat: 'squat', req: 'dumbbells|kettlebell', lvl: 1, areas: ['deep_knee'], sub: ['bw_squat', 'split_squat', 'back_squat', 'leg_press'], load: 'ext', eq2: 'Dumbbell or kettlebell' },
  split_squat: { pat: 'single', lvl: 1, uni: true, sub: ['bulgarian_split_squat', 'reverse_lunge', 'step_up', 'goblet_squat', 'bw_squat'], load: 'opt' },
  bulgarian_split_squat: { pat: 'single', lvl: 2, uni: true, areas: ['deep_knee'], sub: ['split_squat', 'step_up', 'reverse_lunge'], load: 'opt' },
  step_up: { pat: 'single', lvl: 1, uni: true, sub: ['split_squat', 'reverse_lunge', 'bulgarian_split_squat'], load: 'opt' },
  rdl_single: { pat: 'hinge', lvl: 2, uni: true, sub: ['db_rdl', 'kb_swing', 'single_leg_bridge', 'glute_bridge'], load: 'opt' },
  hip_hinge: { pat: 'warm', lvl: 1 },
  calf_raise: { pat: 'calf', lvl: 1, uni: true, sub: ['pogo'], load: 'opt' },
  push_up: { pat: 'push', lvl: 1, areas: ['floor', 'wrist'], sub: ['incline_push_up', 'db_bench', 'db_press'] },
  row: { pat: 'pull', lvl: 1, uni: true, sub: ['band_row', 'trx_row', 'cable_row', 'pull_up'], load: 'opt', eq2: 'Dumbbell, kettlebell or a full bag' },
  hip_flexor: { pat: 'mobility', lvl: 1, uni: true, areas: ['kneeling'], sub: ['wgs'] },
  hip_switch: { pat: 'mobility', lvl: 1, areas: ['floor'], sub: ['wgs'] },
  thoracic_rotation: { pat: 'mobility', lvl: 1, uni: true, areas: ['floor'], sub: ['woodchop', 'cat_cow'] },
  cat_cow: { pat: 'mobility', lvl: 1, areas: ['floor', 'kneeling'], sub: ['thoracic_rotation'] },
};
for (const [k, v] of Object.entries(EX_META)) Object.assign(EXERCISES[k], v);
// [id, name, focus, equipment line, mode, sides, tempo, cue, meta, German: [name, focus, equipment, cue]]
const EX_NEW = [
  ['bw_squat', 'Box squat', 'Legs', 'Chair or box', 'reps', 1, 3, 'Sit back until you touch the chair, then stand up without rocking.',
    { pat: 'squat', lvl: 1, areas: ['deep_knee'], sub: ['goblet_squat', 'split_squat'] },
    ['Kniebeuge auf die Box', 'Beine', 'Stuhl oder Box', 'Setz dich nach hinten, bis du den Stuhl berührst, und steh ohne Schwung auf.']],
  ['back_squat', 'Back squat', 'Legs', 'Barbell and rack', 'reps', 1, 3, 'Bar on the upper back, brace, sit to just above parallel, drive up.',
    { pat: 'squat', req: 'barbell', lvl: 3, areas: ['spine_load', 'deep_knee'], sub: ['goblet_squat', 'leg_press'], load: 'ext' },
    ['Kniebeuge mit Langhantel', 'Beine', 'Langhantel und Ständer', 'Stange auf dem oberen Rücken, Rumpf fest, bis knapp über parallel absenken, kraftvoll hoch.']],
  ['leg_press', 'Leg press', 'Legs', 'Gym machine', 'reps', 1, 3, 'Feet hip-width, lower until the knees bend to about 90 degrees, press without locking out.',
    { pat: 'squat', req: 'gym', lvl: 1, sub: ['back_squat', 'goblet_squat'], load: 'ext' },
    ['Beinpresse', 'Beine', 'Gerät im Studio', 'Füße hüftbreit, absenken, bis die Knie etwa 90 Grad gebeugt sind, drücken ohne durchzustrecken.']],
  ['reverse_lunge', 'Reverse lunge', 'Legs', 'Bodyweight, weights optional', 'reps', 2, 3, 'Step back, lower the back knee toward the floor, push up through the front heel.',
    { pat: 'single', lvl: 1, uni: true, sub: ['split_squat', 'step_up'], load: 'opt' },
    ['Ausfallschritt rückwärts', 'Beine', 'Körpergewicht, Gewichte optional', 'Schritt zurück, hinteres Knie Richtung Boden, über die vordere Ferse hochdrücken.']],
  ['db_rdl', 'Romanian deadlift', 'Hamstrings and glutes', 'Dumbbells or kettlebell', 'reps', 1, 4, 'Soft knees, push the hips back, weights close to the legs, back flat.',
    { pat: 'hinge', req: 'dumbbells|kettlebell', lvl: 2, areas: ['spine_load'], sub: ['kb_swing', 'rdl_single', 'glute_bridge', 'bb_rdl'], load: 'ext' },
    ['Rumänisches Kreuzheben', 'Beinbeuger und Gesäß', 'Kurzhanteln oder Kettlebell', 'Knie leicht gebeugt, Hüfte nach hinten, Gewichte nah an den Beinen, Rücken gerade.']],
  ['bb_rdl', 'Barbell Romanian deadlift', 'Hamstrings and glutes', 'Barbell', 'reps', 1, 4, 'Bar close to the legs, hips back, back flat; stop when the hamstrings pull.',
    { pat: 'hinge', req: 'barbell', lvl: 2, areas: ['spine_load'], sub: ['db_rdl', 'hip_thrust'], load: 'ext' },
    ['Rumänisches Kreuzheben mit Langhantel', 'Beinbeuger und Gesäß', 'Langhantel', 'Stange nah an den Beinen, Hüfte nach hinten, Rücken gerade; stopp, wenn die Beinbeuger ziehen.']],
  ['kb_swing', 'Kettlebell swing', 'Hamstrings and glutes', 'Kettlebell', 'reps', 1, 2, 'Hike the bell back, snap the hips forward; the arms only guide it.',
    { pat: 'hinge', req: 'kettlebell', lvl: 2, areas: ['spine_load'], sub: ['db_rdl', 'glute_bridge'], load: 'ext', power: true },
    ['Kettlebell-Swing', 'Beinbeuger und Gesäß', 'Kettlebell', 'Glocke nach hinten schwingen, Hüfte explosiv nach vorn; die Arme führen nur.']],
  ['hip_thrust', 'Hip thrust', 'Hips and glutes', 'Bench and a weight', 'reps', 1, 3, 'Upper back on the bench, weight on the hips, drive up until the body is level.',
    { pat: 'hinge', req: 'bench+dumbbells|bench+kettlebell|barbell+bench|gym', lvl: 2, sub: ['glute_bridge', 'single_leg_bridge'], load: 'ext' },
    ['Hip Thrust', 'Hüfte und Gesäß', 'Bank und ein Gewicht', 'Oberer Rücken auf der Bank, Gewicht auf der Hüfte, hochdrücken, bis der Körper waagerecht ist.']],
  ['ball_curl', 'Swiss ball leg curl', 'Hamstrings and glutes', 'Swiss ball', 'reps', 1, 3, 'Heels on the ball, hips up, roll the ball in and out slowly.',
    { pat: 'hinge', req: 'swissball', lvl: 2, areas: ['floor'], sub: ['single_leg_bridge', 'glute_bridge'] },
    ['Beincurl auf dem Gymnastikball', 'Beinbeuger und Gesäß', 'Gymnastikball', 'Fersen auf dem Ball, Hüfte oben, den Ball langsam heran- und wegrollen.']],
  ['incline_push_up', 'Incline push-up', 'Upper body', 'Bench, table or wall', 'reps', 1, 3, 'Hands on the edge, body in one line, lower the chest to the edge.',
    { pat: 'push', lvl: 1, areas: ['wrist'], sub: ['push_up', 'db_bench'] },
    ['Liegestütz erhöht', 'Oberkörper', 'Bank, Tisch oder Wand', 'Hände auf der Kante, Körper in einer Linie, Brust zur Kante absenken.']],
  ['db_bench', 'Dumbbell bench press', 'Upper body', 'Dumbbells and bench', 'reps', 1, 3, 'Shoulder blades back and down, lower to the chest, press up.',
    { pat: 'push', req: 'dumbbells+bench|gym', lvl: 2, sub: ['push_up', 'incline_push_up'], load: 'ext' },
    ['Bankdrücken mit Kurzhanteln', 'Oberkörper', 'Kurzhanteln und Bank', 'Schulterblätter zurück und unten, zur Brust absenken, hochdrücken.']],
  ['db_press', 'Overhead press', 'Shoulders', 'Dumbbells or kettlebell', 'reps', 1, 3, 'Ribs down, press straight up; do not arch the lower back.',
    { pat: 'push', req: 'dumbbells|kettlebell|barbell', lvl: 2, areas: ['overhead'], sub: ['push_up', 'db_bench'], load: 'ext' },
    ['Schulterdrücken', 'Schultern', 'Kurzhanteln oder Kettlebell', 'Rippen unten, gerade nach oben drücken; kein Hohlkreuz.']],
  ['band_row', 'Band row', 'Upper body', 'Resistance band', 'reps', 1, 3, 'Band at chest height, pull the elbows back, squeeze the shoulder blades.',
    { pat: 'pull', req: 'band', lvl: 1, sub: ['row', 'trx_row'] },
    ['Rudern mit Band', 'Oberkörper', 'Widerstandsband', 'Band auf Brusthöhe, Ellbogen nach hinten ziehen, Schulterblätter zusammen.']],
  ['trx_row', 'Suspension row', 'Upper body', 'TRX or rings', 'reps', 1, 3, 'Lean back with a straight body, pull the chest to the handles.',
    { pat: 'pull', req: 'trx', lvl: 1, sub: ['row', 'band_row'] },
    ['Rudern am Schlingentrainer', 'Oberkörper', 'TRX oder Ringe', 'Mit gestrecktem Körper zurücklehnen, die Brust zu den Griffen ziehen.']],
  ['cable_row', 'Seated cable row', 'Upper body', 'Gym cable', 'reps', 1, 3, 'Sit tall, pull to the belly, let the shoulders reach forward on the way back.',
    { pat: 'pull', req: 'gym', lvl: 1, sub: ['row', 'lat_pulldown'], load: 'ext' },
    ['Rudern am Kabelzug', 'Oberkörper', 'Kabelzug im Studio', 'Aufrecht sitzen, zum Bauch ziehen, die Schultern auf dem Rückweg nach vorn lassen.']],
  ['lat_pulldown', 'Lat pulldown', 'Upper body', 'Gym machine', 'reps', 1, 3, 'Pull the bar to the upper chest, elbows down and back.',
    { pat: 'pull', req: 'gym', lvl: 1, areas: ['overhead'], sub: ['pull_up', 'cable_row'], load: 'ext' },
    ['Latzug', 'Oberkörper', 'Gerät im Studio', 'Stange zur oberen Brust ziehen, Ellbogen nach unten und hinten.']],
  ['pull_up', 'Pull-up', 'Upper body', 'Pull-up bar', 'reps', 1, 3, 'From a dead hang, pull the chest toward the bar; a band can help.',
    { pat: 'pull', req: 'pullup', lvl: 3, areas: ['overhead'], sub: ['lat_pulldown', 'row'], heavy: true },
    ['Klimmzug', 'Oberkörper', 'Klimmzugstange', 'Aus dem Hang die Brust Richtung Stange ziehen; ein Band kann helfen.']],
  ['farmer_carry', 'Farmer carry', 'Grip and core', 'Dumbbells or kettlebells', 'time', 1, null, 'Heavy weights at your sides, walk tall with short steps.',
    { pat: 'carry', req: 'dumbbells|kettlebell|gym', lvl: 1, sub: ['suitcase_carry'], load: 'ext' },
    ['Farmer’s Walk', 'Griff und Core', 'Kurzhanteln oder Kettlebells', 'Schwere Gewichte seitlich, aufrecht mit kurzen Schritten gehen.']],
  ['suitcase_carry', 'Suitcase carry', 'Core', 'Dumbbell or kettlebell', 'time', 2, null, 'Weight in one hand, walk without leaning to either side.',
    { pat: 'anti_lat', req: 'dumbbells|kettlebell|gym', lvl: 1, uni: true, sub: ['side_plank', 'farmer_carry'], load: 'ext' },
    ['Koffertragen', 'Core', 'Kurzhantel oder Kettlebell', 'Gewicht in einer Hand, gehen, ohne zur Seite zu kippen.']],
  ['ball_rollout', 'Swiss ball rollout', 'Core', 'Swiss ball', 'reps', 1, 4, 'Forearms on the ball, roll out until the hips start to sag, then back.',
    { pat: 'anti_ext', req: 'swissball', lvl: 2, areas: ['floor', 'kneeling'], sub: ['plank', 'dead_bug'] },
    ['Rollout mit Gymnastikball', 'Core', 'Gymnastikball', 'Unterarme auf dem Ball, nach vorn rollen, bis die Hüfte nachgibt, dann zurück.']],
  ['trx_fallout', 'Suspension fallout', 'Core', 'TRX or rings', 'reps', 1, 4, 'Lean into the straps with straight arms, reach forward, hips in line.',
    { pat: 'anti_ext', req: 'trx', lvl: 2, sub: ['plank', 'ball_rollout'] },
    ['Fallout am Schlingentrainer', 'Core', 'TRX oder Ringe', 'Mit gestreckten Armen in die Schlaufen lehnen, nach vorn greifen, Hüfte in Linie.']],
  ['shoulder_tap', 'Plank shoulder tap', 'Core', 'Bodyweight', 'reps', 2, 2, 'High plank, feet wide, tap the opposite shoulder without the hips rocking.',
    { pat: 'anti_rot', lvl: 1, areas: ['floor', 'wrist'], sub: ['bird_dog', 'pallof'] },
    ['Schultertippen im Stütz', 'Core', 'Körpergewicht', 'Hoher Stütz, Füße breit, die andere Schulter antippen, ohne dass die Hüfte wackelt.']],
  ['pallof', 'Pallof press', 'Core', 'Band or cable', 'reps', 2, 3, 'Side-on to the anchor, press the hands straight out and resist the pull.',
    { pat: 'anti_rot', req: 'band|gym', lvl: 1, uni: true, sub: ['bird_dog', 'shoulder_tap'] },
    ['Pallof Press', 'Core', 'Band oder Kabelzug', 'Seitlich zur Verankerung, Hände gerade nach vorn drücken und dem Zug widerstehen.']],
  ['woodchop', 'Woodchop', 'Core', 'Band or cable', 'reps', 2, 3, 'Rotate from the hips and upper back, arms long, from high to low.',
    { pat: 'rotation', req: 'band|gym', lvl: 1, uni: true, sub: ['thoracic_rotation', 'pallof'] },
    ['Holzhacker', 'Core', 'Band oder Kabelzug', 'Aus Hüfte und oberem Rücken drehen, Arme lang, von oben nach unten.']],
  ['band_walk', 'Mini band side walk', 'Hips and glutes', 'Mini band', 'reps', 2, 2, 'Band above the knees, half squat, step sideways without the knees caving in.',
    { pat: 'hip', req: 'miniband', lvl: 1, uni: true, sub: ['clamshell'] },
    ['Seitschritte mit Miniband', 'Hüfte und Gesäß', 'Miniband', 'Band über den Knien, halbe Kniebeuge, seitlich gehen, ohne dass die Knie nach innen fallen.']],
  ['pogo', 'Pogo hops', 'Calves and feet', 'Bodyweight', 'reps', 1, 1, 'Small quick hops on the balls of the feet, stiff ankles, land softly.',
    { pat: 'power', lvl: 2, areas: ['jumping'], sub: ['calf_raise'] },
    ['Pogo-Sprünge', 'Waden und Füße', 'Körpergewicht', 'Kleine, schnelle Sprünge auf den Fußballen, feste Sprunggelenke, weich landen.']],
  ['jump_squat', 'Squat jump', 'Power', 'Bodyweight', 'reps', 1, 3, 'Quarter squat, jump as high as you can, land softly and reset.',
    { pat: 'power', lvl: 3, areas: ['jumping'], sub: ['kb_swing', 'box_jump'] },
    ['Strecksprung', 'Schnellkraft', 'Körpergewicht', 'Viertelkniebeuge, so hoch wie möglich springen, weich landen und neu ansetzen.']],
  ['box_jump', 'Box jump', 'Power', 'Box', 'reps', 1, 4, 'Jump onto the box, land quietly in a half squat, step down.',
    { pat: 'power', req: 'box', lvl: 3, areas: ['jumping'], sub: ['jump_squat', 'kb_swing'] },
    ['Box Jump', 'Schnellkraft', 'Box', 'Auf die Box springen, leise in der halben Kniebeuge landen, heruntersteigen.']],
  ['foam_roll', 'Foam roller: legs', 'Mobility', 'Foam roller', 'time', 1, null, 'Roll quads, calves and glutes slowly; pause on tight spots.',
    { pat: 'mobility', req: 'roller', lvl: 1, areas: ['floor'], sub: ['hip_flexor'] },
    ['Faszienrolle: Beine', 'Mobilität', 'Faszienrolle', 'Oberschenkel, Waden und Gesäß langsam rollen; an festen Stellen kurz halten.']],
  ['wgs', 'World’s greatest stretch', 'Mobility', 'Bodyweight', 'reps', 2, 5, 'Lunge, elbow to the instep, then rotate the arm to the ceiling.',
    { pat: 'mobility', lvl: 1, uni: true, sub: ['hip_flexor', 'thoracic_rotation'] },
    ['Weltbeste Dehnung', 'Mobilität', 'Körpergewicht', 'Ausfallschritt, Ellbogen zum Fußgewölbe, dann den Arm zur Decke drehen.']],
  ['row_warm', 'Rowing machine warm-up', 'Whole body', 'Rowing machine', 'time', 1, null, 'Easy strokes: legs, then body, then arms; build to a light sweat.',
    { pat: 'warm', req: 'rower', lvl: 1 },
    ['Aufwärmen auf dem Rudergerät', 'Ganzkörper', 'Rudergerät', 'Lockere Züge: erst Beine, dann Oberkörper, dann Arme; bis zum leichten Schwitzen.']],
];
for (const [id, name, focus, equip, mode, sides, tempo, cue, meta, de] of EX_NEW)
  EXERCISES[id] = { name, focus, equip, mode, sides, ...(tempo ? { tempo } : {}), cue, ...meta, de };
const SP_LVL = { none: 2, some: 3, experienced: 3 };
const _spHas = (ctx, req) => !req || req.split('|').some(g => g.split('+').every(k => ctx.eq.has(k)));
// Does one exercise fit the day (equipment there, the skip list, experience)? Power moves: experienced; pogo hops also with the bone focus.
function _spFits(id, ctx) {
  const e = EXERCISES[id];
  if (!e || !e.pat || ctx.skip.has(id) || (e.areas || []).some(a => ctx.skip.has(a)) || !_spHas(ctx, e.req)) return false;
  if (e.lvl > SP_LVL[ctx.exp]) return false;
  if (e.pat === 'power' && !(ctx.exp === 'experienced' || (e.lvl <= 2 && ctx.exp === 'some' && ctx.focus.has('bone')))) return false;
  return true;
}
// how much load the exercise can carry on this day: barbell 3, machine 2.5, dumbbells / kettlebell 2, pull-up 2, single-leg 1.5, bodyweight 1
function _spLoad(id, ctx) {
  const e = EXERCISES[id];
  if (e.load === 'ext') return /barbell/.test(e.req || '') ? 3 : e.req === 'gym' ? 2.5 : 2;
  if (e.load === 'opt' && _spHas(ctx, 'dumbbells|kettlebell')) return e.uni ? 2.2 : 2;
  if (e.heavy) return 2;
  return e.uni ? 1.5 : 1;
}
/** The equipment of a day: home (the profile's list) or the gym (everything, machines and cables included). */
function _spCtx(P, gym) {
  const eq = new Set(gym ? [...SP_EQUIP, 'gym'] : P.equip);
  eq.add('bodyweight');
  return { place: gym ? 'gym' : 'home', eq, skip: new Set(P.skip), exp: P.exp, focus: new Set(P.focus), P };
}
// Substitutions for the day: the neighbours in the graph first (breadth first, two steps), then the same pattern; up to 3.
function _spSubs(id, ctx, used) {
  const out = [], seen = new Set([id]);
  let ring = [id];
  for (let d = 0; d < 2 && out.length < 3; d++) {
    const next = [];
    for (const x of ring) for (const y of EXERCISES[x].sub || []) {
      if (seen.has(y) || !EXERCISES[y]) continue;
      seen.add(y); next.push(y);
      if (_spFits(y, ctx) && !used.has(y) && out.length < 3) out.push(y);
    }
    ring = next;
  }
  const pat = EXERCISES[id].pat;
  for (const y of Object.keys(EXERCISES)) if (out.length < 3 && !seen.has(y) && EXERCISES[y].pat === pat && _spFits(y, ctx) && !used.has(y)) { seen.add(y); out.push(y); }
  return out.map(y => ({ id: y, name: EXERCISES[y].name, equip: EXERCISES[y].eq2 || EXERCISES[y].equip }));
}
const SP_DOSE = {   // sets, reps (lo–hi), rest after a pair (s), reps in reserve and RPE (text)
  aa: { sets: 2, lo: 12, hi: 15, rest: 60 }, max: { sets: 3, lo: 4, hi: 6, rest: 150 },
  maint: { sets: 2, lo: 4, hi: 6, rest: 120 }, deload: { sets: 2, lo: 6, hi: 8, rest: 90 },
};
const SP_LOADTXT = {
  aa: 'Moderate weight: 3–4 reps in reserve (RPE 6–7); add a little each week while the reps stay clean',
  max: 'Heavy: about 2 reps in reserve (RPE 8); add weight when all sets feel easier',
  maint: 'Heavy but short: 2–3 reps in reserve (RPE 7–8)',
  deload: 'Light: about half your usual weight, 4 reps in reserve',
  bwaa: 'Controlled: 3–4 reps in reserve',
  bw: 'Slow 3 s lowering; stop 1–2 reps before your form breaks',
  core: 'Stop a set before your form breaks', mob: 'Easy range, no pain', power: 'Full effort, full rest; stop when the height drops', warm: 'Easy',
};
const SP_SLOTS = {
  str: [['squat', 'single'], ['pull'], ['hinge'], ['calf'], ['single', 'squat'], ['push'], ['anti_ext', 'anti_rot', 'anti_lat'], ['carry', 'anti_lat']],
  maint: [['squat', 'single'], ['anti_ext', 'anti_rot', 'anti_lat'], ['hinge'], ['calf'], ['pull'], ['single', 'squat']],
  core: [['anti_ext'], ['anti_rot'], ['anti_lat'], ['hip', 'hinge'], ['carry', 'rotation'], ['anti_ext', 'anti_rot', 'anti_lat']],
};
const SP_CORE_WAVE = [{ rounds: 3, hold: 30, reps: 8 }, { rounds: 2, hold: 45, reps: 10 }, { rounds: 4, hold: 20, reps: 6 }];
const SP_NAME = { aa: 'Strength: foundation', max: 'Strength: heavy', maint: 'Strength maintenance', deload: 'Strength deload', core: 'Core & stability', mob: 'Mobility' };
const SP_WHY = {
  aa: 'First weeks of a strength block: muscles, tendons and technique get ready for heavy loads.',
  max: 'Base phase: heavy, low-rep strength for climbs and sprints, without much extra muscle mass.',
  maint: 'Build phase: one short heavy session holds the strength you built.',
  deload: 'Recovery week: lighter strength keeps the habit without adding fatigue.',
  core: 'A stable trunk and hips keep your position steady when you get tired.',
  mob: 'Mobility keeps you loose without adding fatigue.',
};
const SP_DESC = {
  aa: 'Foundation: moderate weights, more reps, learn the moves.',
  max: 'Heavy, few reps, long rests: quality over quantity.',
  maint: 'Maintenance: two heavy sets, nothing to failure.',
  deload: 'Deload: fewer sets, light weights.',
};
/**
 * One strength, core or mobility session from the athlete's profile (B93).
 * kind 'STR' | 'MAINT' | 'DELOAD' | 'CORE' | 'MOB'; o = { ctx (_spCtx), step 0–2, weeks (strength weeks in a row), v (rotation
 * counter: weeks since FMT_EPOCH), k (session of that kind in the week, 0 or 1), minutes (target) }.
 */
function _spSession(kind, o) {
  const ctx = o.ctx, P = ctx.P, step = Math.max(0, Math.min(STR_MAX_STEP, o.step || 0)), v = o.v || 0, k = o.k || 0;
  const block = kind === 'CORE' ? 'core' : kind === 'MOB' ? 'mob' : kind === 'MAINT' ? 'maint' : kind === 'DELOAD' ? 'deload'
    : (o.weeks || 0) < (P.exp === 'none' ? 4 : 3) ? 'aa' : 'max';
  const want = P.minutes || (block === 'aa' || block === 'max' ? 45 : 30);
  const T = 60 * (block === 'core' ? Math.min(want, 30) : block === 'mob' ? Math.min(want, 20) : block === 'maint' || block === 'deload' ? Math.min(want, 30) : want);
  const used = new Set(), E = id => EXERCISES[id];
  const rowWarm = _spFits('row_warm', ctx);
  const cands = (pats, f) => Object.keys(EXERCISES).filter(id => pats.includes(E(id).pat) && _spFits(id, ctx) && !used.has(id) && (!f || f(id)));
  const item = (id, sets, n, extra) => {
    const e = E(id), time = e.mode === 'time', range = Array.isArray(n);
    const nTxt = range ? `${n[0]}–${n[1]}` : `${n}`, side = e.sides === 2 ? ' per side' : '';
    const per = time ? n * e.sides : (range ? (n[0] + n[1]) / 2 : n) * e.sides * (e.tempo || 3);
    return { id, name: e.name, focus: e.focus, equip: e.eq2 || e.equip, cue: e.cue, sets,
             reps: time ? `${n} s${side}` : `${nTxt}${side}`, dose: `${sets} × ${time ? `${n} s` : nTxt}${side}`,
             pattern: e.pat, _work: per, ...extra };
  };
  let warm = [], groups = [], restRound = 0, rounds = null, warmS = 0;
  if (block === 'mob') {
    warmS = 60;
    const pool = cands(['mobility']);
    const first = pool.includes('foam_roll') ? ['foam_roll'] : [];
    const rest = pool.filter(x => x !== 'foam_roll');
    const order = first.concat(rest.map((_, i) => rest[(v + k + i) % rest.length]));
    for (const id of order) { used.add(id); groups.push([item(id, 2, E(id).mode === 'time' ? (id === 'foam_roll' ? 90 : 45) : 8, { load: SP_LOADTXT.mob, rest: 15 })]); }
    restRound = 15;
  } else if (block === 'core') {
    warmS = 120;
    const W = SP_CORE_WAVE[(v + k) % 3], cyc = Math.floor((v + 3 * k) / 3);
    rounds = W.rounds;
    SP_SLOTS.core.forEach((pats, si) => {
      const c = cands(pats, id => !(E(id).pat === 'hinge' && E(id).load === 'ext') && E(id).pat !== 'power')
        .sort((a, b) => E(a).lvl - E(b).lvl || a.localeCompare(b));
      if (!c.length) return;
      const id = c[(cyc + si) % c.length]; used.add(id);
      const n = E(id).mode === 'time' ? (E(id).pat === 'carry' || /carry/.test(id) ? 30 : W.hold + 5 * step) : W.reps + step;
      groups.push([item(id, rounds, n, { load: SP_LOADTXT.core, rest: 15 })]);
    });
    restRound = 60;
  } else {
    const D = SP_DOSE[block];
    warmS = rowWarm ? 0 : 120;
    if (rowWarm) { used.add('row_warm'); warm.push(item('row_warm', 1, 300, { warm: true, load: SP_LOADTXT.warm, reps: '5 min', dose: '5 min' })); }
    else for (const id of ['hip_hinge', ctx.skip.has('floor') ? 'band_walk' : 'clamshell']) if (!ctx.skip.has(id) && (id === 'hip_hinge' || _spFits(id, ctx))) { used.add(id); warm.push(item(id, 1, 8, { warm: true, load: SP_LOADTXT.warm })); }
    // power first (experienced, or pogo hops with the bone focus), not in foundation weeks or a deload
    const powerOn = (block === 'max' || block === 'maint') && T >= 30 * 60 && (ctx.focus.has('strength') || ctx.focus.has('bone'));
    if (powerOn) {
      const pw = cands(['power']).concat(_spFits('kb_swing', ctx) && ctx.exp === 'experienced' ? ['kb_swing'] : []).sort();
      if (pw.length) { const id = pw[Math.floor(v / 4) % pw.length]; used.add(id); groups.push([item(id, block === 'maint' ? 2 : 3, 5, { load: SP_LOADTXT.power, rest: 60, power: true })]); }
    }
    const slots = SP_SLOTS[block === 'maint' ? 'maint' : 'str'].slice();
    if (ctx.focus.has('resilience')) slots.splice(4, 0, ['hip']);
    const sets = D.sets + (block === 'aa' && step >= 1 ? 1 : 0) + (block === 'max' && step >= 2 && P.exp !== 'none' ? 1 : 0);
    const picked = [];
    slots.forEach((pats, si) => {
      // the first lower-body slot takes squat or single-leg, whichever loads more; later slots keep to their own pattern when they can
      let c = cands(pats, id => E(id).pat !== 'power');
      if (si > 0 && c.some(id => E(id).pat === pats[0])) c = c.filter(id => E(id).pat === pats[0]);
      if (!c.length) return;
      const sc = id => _spLoad(id, ctx) - 0.1 * pats.indexOf(E(id).pat);
      c.sort((a, b) => sc(b) - sc(a) || a.localeCompare(b));
      const top = c.filter(id => sc(id) >= sc(c[0]) - 0.5 && !(sc(id) < 1.2 && sc(c[0]) >= 1.3));   // no two-legged bodyweight lift when a single-leg one is there
      // lifts: the heaviest options, the same for a 4-week block (A / B for the second session); core moves rotate every 3 weeks
      const main = ['squat', 'single', 'hinge', 'pull', 'push', 'calf'].includes(pats[0]);
      const id = main ? top[(Math.floor(v / 4) + k) % top.length] : c[(Math.floor(v / 3) + k) % c.length];
      used.add(id);
      const e = E(id), lift = ['squat', 'single', 'hinge', 'pull', 'push', 'calf'].includes(e.pat);
      const bw = _spLoad(id, ctx) < 2;
      let n, load;
      if (e.mode === 'time') { n = 30 + 5 * step; load = SP_LOADTXT.core; }
      else if (!lift) { n = 8 + step; load = SP_LOADTXT.core; }
      else if (e.heavy) { n = block === 'aa' || block === 'deload' ? [3, 6] : [4, 8]; load = SP_LOADTXT.bw; }        // pull-ups: hard with bodyweight alone
      else if (bw && block !== 'aa' && block !== 'deload') { n = [8, 12]; load = SP_LOADTXT.bw; }
      else if (e.pat === 'calf') { n = block === 'aa' ? [15, 20] : [10, 12]; load = bw ? (block === 'aa' ? SP_LOADTXT.bwaa : SP_LOADTXT.bw) : SP_LOADTXT[block]; }
      else { n = bw && block === 'aa' ? [12, 15] : [D.lo, D.hi]; load = bw ? (block === 'aa' ? SP_LOADTXT.bwaa : SP_LOADTXT.bw) : SP_LOADTXT[block]; }
      if (lift && e.load === 'opt' && !bw) load = 'Hold dumbbells or a kettlebell. ' + load;
      picked.push(item(id, lift ? sets : Math.min(sets, 2), n, { load }));
    });
    for (let i = 0; i < picked.length; i += 2) groups.push(picked.slice(i, i + 2));
    restRound = D.rest;
  }
  // time: warm-up, then per group sets × (work of the group + rest); core and mobility: rounds of the circuit
  const est = () => {
    const w = warmS + warm.reduce((x, e) => x + e._work + 10, 0);
    if (block === 'core') return w + rounds * (groups.reduce((x, g) => x + g[0]._work + 15, 0) + restRound);
    if (block === 'mob') return w + groups.reduce((x, g) => x + g[0].sets * (g[0]._work + restRound), 0);
    return w + groups.reduce((x, g) => x + Math.max(...g.map(e => e.sets)) * (g.reduce((y, e) => y + e._work, 0) + (g[0].cool ? 15 : g[0].power ? 60 : restRound)), 0);
  };
  const minN = block === 'core' ? 4 : block === 'mob' ? 3 : T <= 15 * 60 ? 1 : 2;
  const lastNonPower = () => groups.length > 1 || !groups[0] || !groups[0][0].power;
  while (est() > T + 60 && groups.length > minN && lastNonPower()) {
    const g = groups[groups.length - 1];
    if (g.length > 1) g.pop(); else groups.pop();
  }
  if (block === 'core') while (est() > T + 60 && rounds > 2) { rounds--; groups.forEach(g => g.forEach(e => { e.sets = rounds; e.dose = e.dose.replace(/^\d+/, rounds); })); }
  if (block !== 'core' && block !== 'mob') {
    while (est() > T + 60 && restRound > 90) restRound -= 30;
    while (est() > T + 60 && warm.length > 1) warm.pop();
    // a short session: two sets each and shorter rests before anything else goes
    if (est() > T + 60) groups.forEach(g => g.forEach(e => { if (e.sets > 2) { e.sets = 2; e.dose = e.dose.replace(/^\d+/, 2); } }));
    while (est() > T + 60 && restRound > 60) restRound -= 30;
    // time left over: one more set on the main lifts (up to 4), never in a deload
    let guard = 0;
    while (block !== 'deload' && est() < T - 360 && guard++ < 6) {
      const e = groups.flat().find(x => !x.power && x.sets < 4 && ['squat', 'single', 'hinge', 'pull', 'push'].includes(x.pattern) && !x.bumped);
      if (!e) break;
      e.sets++; e.bumped = true; e.dose = e.dose.replace(/^\d+/, e.sets);
      if (est() > T + 60) { e.sets--; e.dose = e.dose.replace(/^\d+/, e.sets); break; }
    }
  }
  // long sessions with time left: a short mobility cool-down (hips and upper back)
  if ((block === 'max' || block === 'aa') && est() < T - 360) {
    for (const id of cands(['mobility']).slice(0, 2)) { used.add(id); groups.push([item(id, 1, E(id).mode === 'time' ? 45 : 8, { load: SP_LOADTXT.mob, cool: true })]); }
    while (est() > T + 60 && groups[groups.length - 1][0].cool) groups.pop();
  }
  const restTxt = s => (s < 120 ? `Rest ${s} s` : s % 60 ? `Rest ${Math.floor(s / 60)} min ${s % 60} s` : `Rest ${s / 60} min`);
  const L = 'ABCDEFGH';
  const exs = warm.map(e => ({ ...e, rest: 0 })).concat(groups.flatMap((g, gi) => g.map((e, j) => {
    const r = block === 'core' || block === 'mob' || e.cool ? e.rest || 0 : g[0].power ? 60 : j === g.length - 1 ? restRound : 0;
    return { ...e, group: block === 'core' || block === 'mob' ? undefined : g.length > 1 ? `${L[gi]}${j + 1}` : L[gi], rest: r, restText: r ? restTxt(r) : undefined };
  })));
  for (const e of exs) { e.subs = e.warm || e.cool ? [] : _spSubs(e.id, ctx, used); delete e._work; delete e.bumped; }
  const secs = est(), minutes = Math.round(secs / 60);
  const code = block === 'core' ? 'CORE' : block === 'mob' ? 'MOB' : 'STR';
  const power = exs.some(e => e.power);
  return { code, name: SP_NAME[block] + (power && block === 'max' ? ' and power' : ''), zone: block === 'core' ? 'Core' : block === 'mob' ? 'Mobility' : 'Strength',
           minutes, dur: minutes, step, rounds: block === 'core' ? rounds : null, deload: block === 'deload', maintenance: block === 'maint',
           exercises: exs, place: ctx.place, block, why: SP_WHY[block], level: step + 1 };
}
// Indoor rowing (B93): an easy row (Z2) as the alternative to an easy ride or run, or rower intervals as the alternative to
// a key session in the base phase. TSS from duration and effort like hrTSS: hours × IF² × 100 (easy IF 0.70, hard 0.90).
function _spRow(kind, min) {
  if (kind === 'z2') {
    const m = Math.max(20, Math.min(60, Math.round(min / 5) * 5)), tss = Math.round(m / 60 * 0.49 * 100);
    return { kind, name: 'Easy row', minutes: m, tss, text: `Rower instead: ${m} min easy, 18–22 strokes per minute, heart rate in your Z2. About ${tss} TSS.` };
  }
  const tss = Math.round((20 / 60 * 0.81 + 26 / 60 * 0.36) * 100);
  return { kind: 'int', name: 'Rower intervals', minutes: 46, tss,
           text: `No bike? Rower instead: 10 min easy, 5 × 4 min hard (RPE 7–8) with 2 min easy, 8 min easy. About ${tss} TSS.` };
}
/** Strength settings for the apps: the stored profile (or the defaults), a summary line and the options with their labels. */
function _spOut(FB) {
  const P = FB.strength || _spClean({});
  const parts = [SP_LABEL.where[P.gym || P.where === 'home' ? P.where : 'home']];
  if (P.gym && P.where !== 'home') parts.push(P.gymDays.length === 0 ? 'gym any day' : P.gymDays.length === 1 ? `gym on ${_DN[P.gymDays[0] % 7]}` : `gym on ${P.gymDays.map(d => _DN[d % 7]).join(', ').replace(/, ([^,]*)$/, ' and $1')}`);
  parts.push(P.equip.filter(x => x !== 'bodyweight').length ? `${P.equip.filter(x => x !== 'bodyweight').length} pieces of equipment` : 'bodyweight only');
  parts.push(`${FB.coreTarget} a week`);
  if (P.minutes) parts.push(`${P.minutes} min`);
  const opt = o => Object.entries(o).map(([key, label]) => ({ key, label }));
  return { set: !!FB.strength, count: FB.coreTarget, stored: P, summary: parts.join(' · '),
           options: { where: opt(SP_LABEL.where), equip: opt(SP_LABEL.equip), focus: opt(SP_LABEL.focus), exp: opt(SP_LABEL.exp),
                      areas: opt(SP_LABEL.areas), dbKind: opt(SP_LABEL.dbKind), minutes: SP_MIN.slice(),
                      exercises: Object.keys(EXERCISES).filter(id => EXERCISES[id].pat && EXERCISES[id].pat !== 'warm').map(id => ({ key: id, label: EXERCISES[id].name })) } };
}
const FEEL = { 2: 'worse than usual', 3: 'normal', 4: 'good', 5: 'great' };
const TAGS = { legs: 'have heavy legs', stress: 'are stressed', sleep: 'slept badly', sore: 'are sore' };
const TAG_SHORT = { legs: 'heavy legs', stress: 'stressed', sleep: 'slept badly', sore: 'sore' };
const _lc = n => /^VO2/.test(n) ? n : n.toLowerCase().replace(/vo2max/g, 'VO2max');
// Short copy (UX 2): plain words for headlines and one-line reasons; the long texts stay for the detail sheets
const _KEY_SHORT = { VO2: 'VO2max', THR: 'threshold', SST: 'sweet spot', AN: 'anaerobic', GRV: 'gravel', RVO2: 'VO2max', RTHR: 'threshold', RTMP: 'tempo', RHIL: 'hill' };
const _clip = (t, n) => {                                    // safety net: cut at a word, never past n characters
  t = String(t == null ? '' : t);
  if (t.length <= n) return t;
  const k = t.slice(0, n - 1), sp = k.lastIndexOf(' ');
  return (sp > n * 0.6 ? k.slice(0, sp) : k).replace(/[\s,;:·.]+$/, '') + '…';
};
const _durTxt = m => { m = Math.round(m); const h = Math.floor(m / 60), r = m % 60; return h ? (r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`) : `${m} min`; };
const _firstSentence = t => { const m = String(t || '').match(/^.*?[.!?](?=\s|$)/); return m ? m[0] : String(t || ''); };
const RPE = { 1: 'felt easy', 2: 'felt moderate', 3: 'felt hard', 4: 'felt very hard', 5: 'was too hard to finish' };

// ── Exercise detail (B99) ─────────────────────────────────────────────────────
// How to do every exercise of both libraries (B18 and B93): 3–5 steps, 2–3 common mistakes ("Watch out: … → instead …")
// in English and German, and an animated line figure. Not part of the model (no payload, no model time): the apps ask for one
// exercise when its detail opens, CoachEngine.exercise(id, opts) / exerciseJSON (iOS). The library is a literal inside
// _exdLib(), built on first use (Worker startup).
// Figure: a 2D line figure in units of about 1.8 cm (standing height ~96, floor y = 0, y up). Keyframe =
//   [pelvis x, y, torso angle (deg, 90 = upright), head tilt, near ankle x, y, far ankle x, y, near hand x, y, far hand x, y,
//    near foot angle, far foot angle (null: flat when the ankle is near the floor, else at right angles to the shin),
//    spine curve (+ rounds the back, − arches it), shoulder width (front view: < 1 when the trunk turns)]
// Hands are in world units, or relative to the shoulders (r: 1; x along the front of the trunk, y along the trunk).
// Knees and elbows come from two-bone IK, so bones keep their length in every frame; side views face right and the knee
// bends to the front of the leg, the elbow to the back of the arm (b overrides per limb: kN kF eN eF as + / −). Views: s side,
// f front, t without a floor line (side-lying moves drawn from the front and slightly above: clamshell, open book). Turns that a flat chain cannot show (clamshell, 90/90, open book, a knee lifted toward the
// camera) set that middle joint per keyframe (o) and are exempt from the bone-length check (tests/test_coach_exercises.mjs).
// Props (p) move with a joint: [kind, anchor, dx, dy, …]; anchor '~x' = offset along the trunk (front, up). Scene (s) is static.
const EXD_J = ['head', 'neck', 'pelvis', 'sN', 'eN', 'hN', 'sF', 'eF', 'hF', 'pN', 'kN', 'aN', 'tN', 'pF', 'kF', 'aF', 'tF'];
const EXD_LEN = { th: 24, sh: 23, ua: 16, fa: 15, ft: 8, trunk: 30, sho: 27, head: 9, hr: 6.5 };
const _exdDir = d => [Math.cos(d * Math.PI / 180), Math.sin(d * Math.PI / 180)];
const _exdAdd = (a, v, k) => [a[0] + v[0] * k, a[1] + v[1] * k];
// two-bone IK: root a, target b, bones l1 / l2, s = +1 the middle joint on the counter-clockwise side of a→b, −1 clockwise.
// An unreachable target is pulled in along a→b (the test fails on that), so the bones never stretch.
function _exdIK(a, b, l1, l2, s) {
  const dx = b[0] - a[0], dy = b[1] - a[1], d0 = Math.hypot(dx, dy) || 1e-6;
  const d = Math.max(Math.abs(l1 - l2) + 1e-3, Math.min(l1 + l2 - 1e-4, d0)), ux = dx / d0, uy = dy / d0;
  const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  return [[a[0] + ux * x - uy * h * s, a[1] + uy * x + ux * h * s], [a[0] + ux * d, a[1] + uy * d], d0 - d];
}
// One pose: f = keyframe values (interpolated), ov = explicit middle joints {kN, kF, eN, eF}. Returns the 17 joints (EXD_J),
// the spine curve and the unreached distance of each limb (tests).
function _exdPose(X, f, ov) {
  const [px, py, T, H, anx, any, afx, afy, hnx, hny, hfx, hfy, fN, fF, c, sw] = f;
  const front = X.v === 'f', u = _exdDir(T), cc = [-u[1], u[0]], cw = [u[1], -u[0]];
  const P = [px, py], neck = _exdAdd(P, u, EXD_LEN.trunk), sc = _exdAdd(P, u, EXD_LEN.sho), head = _exdAdd(neck, _exdDir(T + (H || 0)), EXD_LEN.head);
  const so = front ? 9 * (sw == null ? 1 : sw) : 0, ho = front ? 5 : 0;
  const sN = _exdAdd(sc, cc, so), sF = _exdAdd(sc, cc, -so), pN = _exdAdd(P, cc, ho), pF = _exdAdd(P, cc, -ho);
  const hand = (x, y) => (X.r ? [sc[0] + cw[0] * x + u[0] * y, sc[1] + cw[1] * x + u[1] * y] : [x, y]);
  const b = X.b || (front ? '-+-+' : '++--'), sg = i => (b[i] === '-' ? -1 : 1), miss = {};
  const limb = (root, tgt, l1, l2, s, mid, key) => {
    if (mid) return [mid, tgt];
    const r = _exdIK(root, tgt, l1, l2, s); miss[key] = r[2]; return r;
  };
  const [kN, aN] = limb(pN, [anx, any], EXD_LEN.th, EXD_LEN.sh, sg(0), ov.kN, 'N');
  const [kF, aF] = limb(pF, [afx, afy], EXD_LEN.th, EXD_LEN.sh, sg(1), ov.kF, 'F');
  const [eN, hN] = limb(sN, hand(hnx, hny), EXD_LEN.ua, EXD_LEN.fa, sg(2), ov.eN, 'hN');
  const [eF, hF] = limb(sF, hand(hfx, hfy), EXD_LEN.ua, EXD_LEN.fa, sg(3), ov.eF, 'hF');
  const toe = (a, k, ang, side) => {
    if (ang != null) return _exdAdd(a, _exdDir(ang), front ? 4 : EXD_LEN.ft);
    if (a[1] <= 4.5) return front ? [a[0] + side * 3, a[1] - 2.6] : [a[0] + 7.6, a[1] - 2.5];
    const l = Math.hypot(a[0] - k[0], a[1] - k[1]) || 1, s = [(a[0] - k[0]) / l, (a[1] - k[1]) / l];
    return front ? _exdAdd(a, s, 3) : _exdAdd(a, [-s[1], s[0]], EXD_LEN.ft);
  };
  const tN = toe(aN, kN, fN, -1), tF = toe(aF, kF, fF, 1);
  return { pts: [head, neck, P, sN, eN, hN, sF, eF, hF, pN, kN, aN, tN, pF, kF, aF, tF], c: c || 0, u, cc, cw, sc, miss };
}
// props of one pose as drawing primitives: ['l', x1, y1, x2, y2, style], ['c', x, y, r, fill, style], ['r', x, y, w, h, fill, style]
// (y up, x / y of a rect = its lower left corner); style e = equipment, b = band, s = strap (thicker), m = mat.
function _exdProps(X, Q) {
  const J = Object.fromEntries(EXD_J.map((k, i) => [k, Q.pts[i]]));
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  J.hM = mid(J.hN, J.hF); J.aM = mid(J.aN, J.aF); J.sh = Q.sc;
  const at = (a, dx, dy) => {
    if (a[0] === '~') { const p = J[a.slice(1)]; return [p[0] + Q.cw[0] * (dx || 0) + Q.u[0] * (dy || 0), p[1] + Q.cw[1] * (dx || 0) + Q.u[1] * (dy || 0)]; }
    return [J[a][0] + (dx || 0), J[a][1] + (dy || 0)];
  };
  const out = [];
  for (const p of X.p || []) {
    const k = p[0];
    if (k === 'db') { const [x, y] = at(p[1], p[2], p[3]);
      if (X.v === 'f') out.push(['r', x - 6.5, y - 3.2, 3, 6.4, 1, 'e'], ['r', x + 3.5, y - 3.2, 3, 6.4, 1, 'e'], ['l', x - 3.5, y, x + 3.5, y, 'e']);
      else out.push(['c', x, y, 3.4, 1, 'e']); }
    else if (k === 'kb') { const [x, y] = at(p[1], p[2], p[3]); out.push(['c', x, y - 1.8, 2.4, 0, 'e'], ['c', x, y - 6.2, 4.6, 1, 'e']); }
    else if (k === 'bb') { const [x, y] = at(p[1], p[2], p[3]); out.push(['c', x, y, p[4] || 8.5, 0, 'e'], ['c', x, y, 1.6, 1, 'e']); }
    else if (k === 'bar') { const [x, y] = at(p[1], p[2], p[3]); out.push(['c', x, y, 1.7, 1, 'e']); }
    else if (k === 'ball') { const [x, y] = at(p[1], p[2], p[3]); out.push(['c', x, y, p[4], 0, 'e']); }
    else if (k === 'roller') { const [x, y] = at(p[1], p[2], p[3]); out.push(['c', x, y, 4.6, 0, 'e'], ['c', x, y, 1.2, 1, 'e']); }
    else if (k === 'band' || k === 'cable' || k === 'strap') { const [x, y] = at(p[3], p[4], p[5]); out.push(['l', p[1], p[2], x, y, k === 'band' ? 'b' : k === 'strap' ? 's' : 'e']); }
    else if (k === 'bandj') { const a = at(p[1]), z = at(p[2]); out.push(['l', a[0], a[1], z[0], z[1], 'b']); }
    else if (k === 'seat') { const [x] = at(p[1]); out.push(['r', x - 6, p[2], 12, 3, 1, 'e']); }
    else if (k === 'seg') { const c = at(p[1], p[2], p[3]), d = _exdDir(p[4]), h = p[5] / 2; out.push(['l', c[0] - d[0] * h, c[1] - d[1] * h, c[0] + d[0] * h, c[1] + d[1] * h, 'e']); }
    else if (k === 'stick') { const a = _exdAdd(_exdAdd(J.pelvis, Q.cc, 6.8), Q.u, -6), z = _exdAdd(_exdAdd(J.pelvis, Q.cc, 6.8), Q.u, 47); out.push(['l', a[0], a[1], z[0], z[1], 'e']); }
  }
  return out;
}
// scene macros → primitives
function _exdScene(X) {
  const out = [];
  for (const s of X.s || []) {
    if (s[0] === 'bench') { const [, x, top, w] = s; out.push(['l', x + 3, top - 4, x + 3, 0, 'e'], ['l', x + w - 3, top - 4, x + w - 3, 0, 'e'], ['r', x, top - 4, w, 4, 1, 'e']); }
    else if (s[0] === 'box') out.push(['r', s[1], 0, s[2], s[3], 1, 'e']);
    else if (s[0] === 'mat') out.push(['r', s[1], X.v === 't' ? s[3] : 0, s[2] - s[1], X.v === 't' ? s[4] : 1.2, 1, 'm']);
    else if (s[0] === 'post') out.push(['l', s[1], 0, s[1], s[2], 'e'], ['l', s[1] - 5, 0, s[1] + 5, 0, 'e']);
    else out.push(s.length === 5 && s[0] === 'l' ? [...s, 'e'] : s);
  }
  return out;
}
// interpolated keyframe values (null stays null when both are null)
function _exdLerp(a, b, t) {
  const n = Math.max(a.length, b.length), o = [];
  for (let i = 0; i < n; i++) {
    const x = a[i], y = b[i];
    const d = (i === 12 || i === 13) && x != null && y != null ? ((y - x + 540) % 360) - 180 : y - x;   // feet: the short way round
    o.push(x == null && y == null ? null : x == null ? y : y == null ? x : x + d * t);
  }
  return o;
}
// keyframes with the automatic foot angles resolved (so a flat foot and a pointed one interpolate smoothly)
function _exdFeet(X) {
  return X.k.map((f, i) => {
    if (f[12] != null && f[13] != null) return f;
    const Q = _exdPose(X, f, _exdOv(X, i)), ang = (a, t) => Math.atan2(t[1] - a[1], t[0] - a[0]) * 180 / Math.PI;
    const g = f.slice(); while (g.length < 14) g.push(null);
    if (g[12] == null) g[12] = ang(Q.pts[11], Q.pts[12]);
    if (g[13] == null) g[13] = ang(Q.pts[15], Q.pts[16]);
    return g;
  });
}
const _exdOv = (X, i) => (X.o && X.o[i]) || {};
function _exdOvLerp(X, i, j, t) {
  const a = _exdOv(X, i), b = _exdOv(X, j), o = {};
  for (const k of ['kN', 'kF', 'eN', 'eF']) if (a[k] && b[k]) o[k] = [a[k][0] + (b[k][0] - a[k][0]) * t, a[k][1] + (b[k][1] - a[k][1]) * t];
  return o;
}
const _exdR = v => Math.round(v * 10) / 10;
function _exdFrame(X, f, ov) {
  const Q = _exdPose(X, f, ov), fl = X.flip ? -1 : 1;
  const j = []; for (const p of Q.pts) j.push(_exdR(p[0] * fl), _exdR(p[1]));
  const g = _exdProps(X, Q).map(pr => _exdFlipPrim(pr, fl));
  return { j, c: _exdR(Q.c * fl), g, _miss: Q.miss };
}
function _exdFlipPrim(p, fl) {
  const r = p.map(v => (typeof v === 'number' ? _exdR(v) : v));
  if (fl > 0) return r;
  if (r[0] === 'l') { r[1] = -r[1]; r[3] = -r[3]; }
  else if (r[0] === 'c') r[1] = -r[1];
  else if (r[0] === 'r') r[1] = _exdR(-r[1] - r[3]);
  return r;
}
const EXD_STEPS = 8;   // samples per keyframe segment (the apps interpolate between them)
// The figure of one exercise: keyframes (Reduce Motion), the sampled path (animation), the static scene and the bounds.
function _exdFigure(X) {
  const K = _exdFeet(X), frames = K.map((f, i) => _exdFrame(X, f, _exdOv(X, i)));
  const path = [];
  for (let i = 0; i + 1 < K.length; i++) {
    const seg = [];
    for (let s = 0; s <= EXD_STEPS; s++) { const t = s / EXD_STEPS; seg.push(_exdFrame(X, _exdLerp(K[i], K[i + 1], t), _exdOvLerp(X, i, i + 1, t))); }
    path.push(seg);
  }
  const scene = _exdScene(X).map(pr => _exdFlipPrim(pr, X.flip ? -1 : 1));
  let x0 = Infinity, y0 = X.v === 't' ? Infinity : 0, x1 = -Infinity, y1 = -Infinity;
  const grow = (x, y, r) => { x0 = Math.min(x0, x - r); x1 = Math.max(x1, x + r); y0 = Math.min(y0, y - r); y1 = Math.max(y1, y + r); };
  const prim = p => { if (p[0] === 'l') { grow(p[1], p[2], 1); grow(p[3], p[4], 1); } else if (p[0] === 'c') grow(p[1], p[2], p[3] + 1); else { grow(p[1], p[2], 1); grow(p[1] + p[3], p[2] + p[4], 1); } };
  for (const seg of path) for (const fr of seg) {
    for (let i = 0; i < fr.j.length; i += 2) grow(fr.j[i], fr.j[i + 1], i === 0 ? EXD_LEN.hr + 1 : 2);
    fr.g.forEach(prim);
  }
  scene.forEach(prim);
  return { view: X.v || 's', rep: X.rep || 2800, frames, path, scene, box: [x0, y0, x1, y1].map(_exdR) };
}
// The library (geometry and text), built on first use. st = steps [en, de]; mi = mistakes [watch out en, instead en, de, de];
// alt = what the animation shows (VoiceOver / alt text) [en, de].
let _EXD = null;
function _exdLib() {
  return _EXD || (_EXD = {
    plank: { v: 's', s: [['mat', -80, 22]],
      k: [[-25.6, 9.5, 18.3, 0, -71.2, 4, -71.2, 4, 15, 2, 14, 2, 190, 190],
          [-26.8, 14.3, 7.8, 0, -73.1, 7.9, -73.1, 7.9, 15, 2, 14, 2, 255, 255]],
      alt: ['from the knees up into a straight forearm plank', 'von den Knien in einen geraden Unterarmstütz'],
      st: [['Forearms on the mat, elbows under the shoulders, hands relaxed.', 'Unterarme auf die Matte, Ellbogen unter den Schultern, Hände locker.'],
           ['Step the feet back and lift the knees: head, hips and heels in one line.', 'Füße nach hinten setzen und die Knie anheben: Kopf, Hüfte und Fersen in einer Linie.'],
           ['Draw the belly button in a little and squeeze the glutes.', 'Bauchnabel leicht einziehen und das Gesäß anspannen.'],
           ['Breathe slowly and steadily; hold for the set time.', 'Ruhig und gleichmäßig atmen; die vorgegebene Zeit halten.']],
      mi: [['the hips sag and the lower back arches', 'tuck the pelvis slightly and squeeze the glutes', 'die Hüfte sackt durch und der untere Rücken fällt ins Hohlkreuz', 'das Becken leicht aufrichten und das Gesäß anspannen'],
           ['the hips pike up toward the ceiling', 'lower them until shoulders, hips and heels line up', 'die Hüfte ragt nach oben', 'sie absenken, bis Schultern, Hüfte und Fersen eine Linie bilden'],
           ['holding the breath', 'breathe out slowly and keep breathing', 'die Luft anhalten', 'langsam ausatmen und weiteratmen']] },
    side_plank: { v: 'f', b: '----', s: [['mat', -82, 22]],
      k: [[-28.2, 14.3, 26, 0, -75, 12.7, -72.4, 3, -7.8, 64.7, 15, 2, 190, 190],
          [-28.4, 19.8, 14.8, 0, -75, 12.7, -72.4, 3, -4.6, 65.9, 15, 2, 190, 190]],
      alt: ['lifting the hips from the mat into a straight side plank', 'die Hüfte von der Matte in einen geraden Seitstütz heben'],
      st: [['Lie on your side, elbow under the shoulder, forearm on the mat.', 'Auf die Seite legen, Ellbogen unter der Schulter, Unterarm auf der Matte.'],
           ['Stack the feet and hips; head in line with the spine.', 'Füße und Hüften übereinander; Kopf in Verlängerung der Wirbelsäule.'],
           ['Press the forearm down and lift the hips until the body is straight.', 'Den Unterarm in den Boden drücken und die Hüfte heben, bis der Körper gerade ist.'],
           ['Hold and breathe; switch sides after the set time.', 'Halten und atmen; nach der vorgegebenen Zeit die Seite wechseln.']],
      mi: [['the hips sink toward the mat', 'push the lower hip up and keep the body in one line', 'die Hüfte sinkt Richtung Matte', 'die untere Hüfte nach oben schieben und den Körper in einer Linie halten'],
           ['the top hip rolls forward or back', 'keep the hips stacked, one above the other', 'die obere Hüfte kippt nach vorn oder hinten', 'die Hüften übereinander halten'],
           ['the shoulder shrugs up to the ear', 'push the floor away and keep the neck long', 'die Schulter zieht zum Ohr', 'den Boden wegdrücken und den Nacken lang lassen']] },
    dead_bug: { v: 's', s: [['mat', -60, 50]],
      k: [[0, 7, 180, 0, 23, 31, 20, 31, -22, 37, -26, 37],
          [0, 7, 180, 0, 46, 11, 20, 31, -22, 37, -56, 10]],
      alt: ['lowering one arm and the opposite leg while the back stays down', 'einen Arm und das gegenüberliegende Bein absenken, der Rücken bleibt am Boden'],
      st: [['Lie on your back, arms pointing to the ceiling, hips and knees bent to 90 degrees.', 'Auf den Rücken legen, Arme zur Decke, Hüfte und Knie 90 Grad gebeugt.'],
           ['Press the lower back gently into the floor.', 'Den unteren Rücken sanft in den Boden drücken.'],
           ['Breathing out, slowly lower one arm overhead and the opposite leg toward the floor.', 'Mit dem Ausatmen einen Arm über den Kopf und das gegenüberliegende Bein langsam Richtung Boden senken.'],
           ['Stop just above the floor, come back and switch sides.', 'Knapp über dem Boden stoppen, zurückführen und die Seite wechseln.']],
      mi: [['the lower back lifts off the floor', 'lower the leg less far and keep the back down', 'der untere Rücken hebt vom Boden ab', 'das Bein weniger weit absenken und den Rücken unten halten'],
           ['moving fast and swinging', 'move slowly, about 4 seconds per rep', 'schnell und mit Schwung bewegen', 'langsam bewegen, etwa 4 Sekunden pro Wiederholung'],
           ['holding the breath', 'breathe out as the arm and leg go down', 'die Luft anhalten', 'ausatmen, während Arm und Bein sinken']] },
    bird_dog: { v: 's', s: [['mat', -55, 70]],
      k: [[0, 26, 12.85, 0, -23, 3, -24, 3, 27.3, 1.5, 26.3, 1.5, 182, 182],
          [0, 26, 12.85, 0, -23, 3, -46.8, 27, 56.8, 33, 26.3, 1.5, 182]],
      alt: ['reaching one arm forward and the opposite leg back from all fours', 'aus dem Vierfüßlerstand einen Arm nach vorn und das gegenüberliegende Bein nach hinten strecken'],
      st: [['On all fours: hands under the shoulders, knees under the hips.', 'Vierfüßlerstand: Hände unter den Schultern, Knie unter der Hüfte.'],
           ['Brace the trunk lightly, back flat like a table.', 'Den Rumpf leicht anspannen, Rücken flach wie ein Tisch.'],
           ['Reach one arm forward and the opposite leg back until both are level with the body.', 'Einen Arm nach vorn und das gegenüberliegende Bein nach hinten strecken, bis beide auf Körperhöhe sind.'],
           ['Pause, return slowly and switch sides.', 'Kurz halten, langsam zurück und die Seite wechseln.']],
      mi: [['the hips turn open as the leg lifts', 'keep both hip bones pointing at the floor', 'die Hüfte dreht sich beim Beinheben auf', 'beide Hüftknochen zum Boden zeigen lassen'],
           ['the leg lifts too high and the back arches', 'stop at hip height and reach long instead of high', 'das Bein geht zu hoch und der Rücken fällt ins Hohlkreuz', 'auf Hüfthöhe stoppen und lang statt hoch strecken'],
           ['the head drops or tips back', 'look at the floor just ahead of the hands', 'der Kopf hängt oder geht in den Nacken', 'auf den Boden knapp vor den Händen schauen']] },
    copenhagen: { v: 'f', b: '----', s: [['bench', -90, 29, 26], ['mat', -60, 25]],
      k: [[-28, 15, 25, 0, -73.8, 32, -72, 3, -7.3, 65, 15, 2, 180, 190],
          [-27, 27, 0, 0, -73.8, 32, -73.8, 22, 0, 66, 15, 2, 180, 180]],
      alt: ['lifting the hips with the top leg on a bench, seen from the front', 'die Hüfte heben, das obere Bein liegt auf der Bank, von vorn gesehen'],
      st: [['Lie on your side next to a bench, elbow under the shoulder.', 'Seitlich neben eine Bank legen, Ellbogen unter der Schulter.'],
           ['Put the top leg on the bench: the inside of the foot, or the knee for an easier version.', 'Das obere Bein auf die Bank legen: die Innenseite des Fußes, leichter mit dem Knie.'],
           ['Lift the hips until the body is straight and bring the bottom leg up toward the bench.', 'Die Hüfte heben, bis der Körper gerade ist, und das untere Bein Richtung Bank anheben.'],
           ['Hold and breathe, then switch sides.', 'Halten und atmen, dann die Seite wechseln.']],
      mi: [['the hips drop or pike', 'keep shoulders, hips and feet in one line', 'die Hüfte sackt ab oder knickt ein', 'Schultern, Hüfte und Füße in einer Linie halten'],
           ['starting with the foot on the bench when it is too hard', 'start with the knee on the bench and move out to the foot later', 'mit dem Fuß auf der Bank beginnen, obwohl es zu schwer ist', 'mit dem Knie auf der Bank anfangen und später zum Fuß wechseln'],
           ['the top hip rolls forward', 'keep the hips stacked', 'die obere Hüfte kippt nach vorn', 'die Hüften übereinander halten']] },
    glute_bridge: { v: 's', s: [['mat', -48, 30]],
      k: [[0, 7, 180, 0, 20.7, 3, 20.7, 3, 3, 2.5, 3, 2.5],
          [-1.75, 17.5, 200.7, -20.7, 20.7, 3, 20.7, 3, 3, 2.5, 3, 2.5]],
      alt: ['lifting the hips from the floor into a bridge', 'die Hüfte vom Boden in die Brücke heben'],
      st: [['Lie on your back, knees bent, feet flat and hip-width apart.', 'Auf den Rücken legen, Knie gebeugt, Füße flach und hüftbreit.'],
           ['Press the heels down and lift the hips until knees, hips and shoulders line up.', 'Die Fersen in den Boden drücken und die Hüfte heben, bis Knie, Hüfte und Schultern eine Linie bilden.'],
           ['Squeeze the glutes for a second at the top, ribs down.', 'Oben eine Sekunde das Gesäß anspannen, Rippen unten.'],
           ['Lower slowly; breathe out on the way up.', 'Langsam absenken; beim Hochgehen ausatmen.']],
      mi: [['arching the lower back to get higher', 'stop when the body is straight and squeeze the glutes', 'mit einem Hohlkreuz höher kommen wollen', 'stoppen, wenn der Körper gerade ist, und das Gesäß anspannen'],
           ['pushing through the toes', 'press through the heels', 'über die Zehen drücken', 'über die Fersen drücken'],
           ['the knees fall in or out', 'keep the knees in line with the feet', 'die Knie fallen nach innen oder außen', 'die Knie in Linie mit den Füßen halten']] },
    single_leg_bridge: { v: 's', s: [['mat', -48, 30]],
      k: [[0, 7, 180, 0, 20.7, 3, 31, 40, 3, 2.5, 3, 2.5],
          [-1.75, 17.5, 200.7, -20.7, 20.7, 3, 42, 34, 3, 2.5, 3, 2.5]],
      alt: ['lifting the hips on one leg, the other leg straight', 'die Hüfte auf einem Bein heben, das andere Bein gestreckt'],
      st: [['Lie on your back, one foot flat on the floor, the other leg straight and raised.', 'Auf den Rücken legen, ein Fuß flach am Boden, das andere Bein gestreckt in der Luft.'],
           ['Press through the heel of the floor foot and lift the hips.', 'Über die Ferse des Standbeins drücken und die Hüfte heben.'],
           ['Keep the hips level at the top and squeeze the glute.', 'Oben die Hüfte waagerecht halten und das Gesäß anspannen.'],
           ['Lower slowly, finish the reps and switch legs.', 'Langsam absenken, die Wiederholungen beenden und das Bein wechseln.']],
      mi: [['the hip on the free-leg side drops', 'keep both hips at the same height, and lift less high if you need to', 'die Hüfte auf der Seite des freien Beins sinkt ab', 'beide Hüften auf gleicher Höhe halten und notfalls weniger hoch heben'],
           ['the lower back arches at the top', 'keep the ribs down and stop when the body is straight', 'oben entsteht ein Hohlkreuz', 'die Rippen unten halten und stoppen, wenn der Körper gerade ist'],
           ['the free leg bends or swings', 'keep it straight and still', 'das freie Bein beugt sich oder schwingt', 'es gestreckt und ruhig halten']] },
    clamshell: { v: 't', b: '++-+', p: [['bandj', 'kN', 'kF']],
      k: [[0, 30, 180, 0, 2, 16, 2, 20, -57, 28, -16, 20, 200, 200],
          [0, 30, 180, 0, 2, 16, 2, 20, -57, 28, -16, 20, 200, 200]],
      o: [{ kN: [20, 14], kF: [21, 19], eF: [-22, 25] }, { kN: [20, 14], kF: [16, 37], eF: [-22, 25] }],
      alt: ['opening the top knee while the feet stay together, seen from the front', 'das obere Knie öffnen, die Füße bleiben zusammen, von vorn gesehen'],
      st: [['Lie on your side, hips and knees bent, feet together; rest the head on your arm.', 'Auf die Seite legen, Hüfte und Knie gebeugt, Füße zusammen; den Kopf auf den Arm legen.'],
           ['Stack the hips; a mini band above the knees if you have one.', 'Die Hüften übereinander; ein Miniband über den Knien, falls vorhanden.'],
           ['Keeping the feet together, open the top knee as far as the pelvis stays still.', 'Die Füße zusammenhalten und das obere Knie so weit öffnen, wie das Becken ruhig bleibt.'],
           ['Close slowly; finish the reps and switch sides.', 'Langsam schließen; die Wiederholungen beenden und die Seite wechseln.']],
      mi: [['the pelvis rolls back as the knee opens', 'open less far and keep the hips stacked', 'das Becken rollt beim Öffnen nach hinten', 'weniger weit öffnen und die Hüften übereinander halten'],
           ['the feet come apart', 'keep the heels touching', 'die Füße gehen auseinander', 'die Fersen zusammenhalten'],
           ['rushing the reps', 'open and close slowly, about 2 seconds each way', 'die Wiederholungen hetzen', 'langsam öffnen und schließen, je etwa 2 Sekunden']] },
    goblet_squat: { v: 's', r: 1, p: [['kb', 'hM', 0, 3]],
      k: [[0, 49.7, 90, 0, 1.5, 3, -1.5, 3, 9, -10, 8, -10],
          [-14, 24, 58, -10, 1.5, 3, -1.5, 3, 9, -10, 8, -10]],
      alt: ['squatting from standing to the bottom position, weight at the chest', 'Kniebeuge vom Stand in die tiefe Position, Gewicht vor der Brust'],
      st: [['Hold a dumbbell or kettlebell at the chest, feet a little wider than hip-width, toes slightly out.', 'Kurzhantel oder Kettlebell vor der Brust halten, Füße etwas breiter als hüftbreit, Zehen leicht nach außen.'],
           ['Brace the trunk and breathe in.', 'Den Rumpf anspannen und einatmen.'],
           ['Sit down between the heels, knees tracking over the toes, chest up.', 'Zwischen die Fersen setzen, Knie über den Zehen, Brust aufrecht.'],
           ['Go as deep as you can with a flat back, then stand up and breathe out.', 'So tief, wie es mit geradem Rücken geht, dann aufstehen und ausatmen.']],
      mi: [['the knees cave inward', 'push them out over the middle toes', 'die Knie fallen nach innen', 'sie über die mittleren Zehen nach außen schieben'],
           ['the heels lift off the floor', 'keep the weight over the whole foot and widen the stance a little', 'die Fersen heben ab', 'das Gewicht auf dem ganzen Fuß lassen und den Stand etwas verbreitern'],
           ['the lower back rounds at the bottom', 'stop just above that point', 'der untere Rücken rundet sich unten', 'knapp darüber stoppen']] },
    split_squat: { v: 's', r: 1,
      k: [[-1, 44, 90, 0, 20, 3, -22, 6, 1.5, -30, 0, -30, null, -40],
          [-3, 27, 88, 0, 20, 3, -22, 6, 1.5, -30, 0, -30, null, -40]],
      alt: ['lowering the back knee straight down in a split stance', 'im Schrittstand das hintere Knie senkrecht absenken'],
      st: [['Take a long split stance: front foot flat, back heel lifted.', 'Einen langen Schrittstand einnehmen: vorderer Fuß flach, hintere Ferse angehoben.'],
           ['Torso upright, hands on the hips or holding weights.', 'Oberkörper aufrecht, Hände an der Hüfte oder mit Gewichten.'],
           ['Lower the back knee straight down until it almost touches the floor.', 'Das hintere Knie senkrecht absenken, bis es fast den Boden berührt.'],
           ['Push up through the front foot; finish the reps, then switch legs.', 'Über den vorderen Fuß hochdrücken; die Wiederholungen beenden, dann das Bein wechseln.']],
      mi: [['the stance is too short and the front heel lifts', 'step longer so the front shin stays nearly upright', 'der Schritt ist zu kurz und die vordere Ferse hebt ab', 'länger stellen, damit das vordere Schienbein fast senkrecht bleibt'],
           ['the front knee falls inward', 'keep it over the middle of the foot', 'das vordere Knie fällt nach innen', 'es über der Fußmitte halten'],
           ['leaning forward and pushing off the back leg', 'stay upright and drive through the front foot', 'nach vorn lehnen und vom hinteren Bein abdrücken', 'aufrecht bleiben und über den vorderen Fuß drücken']] },
    bulgarian_split_squat: { v: 's', r: 1, s: [['bench', -42, 24, 22]],
      k: [[-2, 45, 85, 0, 16, 3, -32, 27, 1.5, -30, 0, -30, null, 185],
          [-6, 28, 80, 0, 16, 3, -32, 27, 1.5, -30, 0, -30, null, 185]],
      alt: ['lowering on the front leg with the back foot on a bench', 'auf dem vorderen Bein absenken, der hintere Fuß liegt auf der Bank'],
      st: [['Stand in front of a bench and put the top of the back foot on it.', 'Vor eine Bank stellen und den hinteren Fuß mit dem Spann darauf legen.'],
           ['Place the front foot far enough forward that the shin stays nearly upright at the bottom.', 'Den vorderen Fuß so weit vorn aufsetzen, dass das Schienbein unten fast senkrecht bleibt.'],
           ['Lower straight down under control until the front thigh is about level.', 'Kontrolliert senkrecht absenken, bis der vordere Oberschenkel etwa waagerecht ist.'],
           ['Push up through the whole front foot; switch legs after the set.', 'Über den ganzen vorderen Fuß hochdrücken; nach dem Satz das Bein wechseln.']],
      mi: [['the front foot is too close to the bench', 'step further out so the knee does not shoot far past the toes', 'der vordere Fuß steht zu nah an der Bank', 'weiter nach vorn stellen, damit das Knie nicht weit über die Zehen schiebt'],
           ['the front knee caves in', 'keep it in line with the foot', 'das vordere Knie fällt nach innen', 'es in Linie mit dem Fuß halten'],
           ['bouncing out of the bottom', 'lower slowly and pause for a moment', 'unten abfedern', 'langsam absenken und kurz halten']] },
    step_up: { v: 's', r: 1, s: [['box', 4, 26, 22]],
      k: [[0, 44, 80, 0, 12, 25, -10, 3, 1.5, -30, 0, -30, null, -18],
          [6, 58, 84, 0, 12, 25, -8, 26, 1.5, -30, 0, -30, null, -20],
          [11, 71, 90, 0, 12, 25, 9, 25.2, 1.5, -30, 0, -30, null, -18]],
      alt: ['stepping up onto a box with one leg', 'mit einem Bein auf eine Box steigen'],
      st: [['Put the whole foot on a step or box at about knee height or lower.', 'Den ganzen Fuß auf eine Stufe oder Box setzen, etwa kniehoch oder niedriger.'],
           ['Lean slightly forward over the front foot.', 'Leicht nach vorn über den vorderen Fuß lehnen.'],
           ['Push through the front foot and stand up tall on the box.', 'Über den vorderen Fuß drücken und aufrecht auf der Box stehen.'],
           ['Lower slowly with the same leg; finish the reps, then switch.', 'Mit demselben Bein langsam absenken; die Wiederholungen beenden, dann wechseln.']],
      mi: [['pushing off the back leg', 'let the back foot only touch the floor lightly', 'vom hinteren Bein abdrücken', 'den hinteren Fuß nur leicht aufsetzen'],
           ['the front knee caves in', 'keep it over the middle of the foot', 'das vordere Knie fällt nach innen', 'es über der Fußmitte halten'],
           ['dropping down fast', 'lower under control', 'schnell herunterfallen', 'kontrolliert absenken']] },
    rdl_single: { v: 's', p: [['db', 'hN', 0, 0]],
      k: [[0, 49.5, 90, 0, 1.5, 3, -6, 8, 2, 47, -1, 47],
          [-14, 46, 10, 0, 1.5, 3, -59.9, 37.9, 13, 21, 11, 21]],
      alt: ['hinging forward on one leg, the free leg reaching back', 'auf einem Bein nach vorn neigen, das freie Bein streckt sich nach hinten'],
      st: [['Stand on one leg, knee soft; hold a weight in the opposite hand, or none.', 'Auf einem Bein stehen, Knie leicht gebeugt; ein Gewicht in der anderen Hand oder ohne.'],
           ['Hinge at the hip: the chest goes forward as the free leg goes back, in one line.', 'In der Hüfte beugen: Brust nach vorn, das freie Bein nach hinten, in einer Linie.'],
           ['Lower until the trunk is about level or the hamstring pulls.', 'Absenken, bis der Oberkörper etwa waagerecht ist oder der Beinbeuger zieht.'],
           ['Drive the hip forward to stand up; switch legs after the set.', 'Die Hüfte nach vorn schieben, um aufzurichten; nach dem Satz das Bein wechseln.']],
      mi: [['the back rounds while reaching for the floor', 'keep the back flat and stop higher', 'der Rücken rundet sich beim Greifen Richtung Boden', 'den Rücken gerade halten und höher stoppen'],
           ['the hip of the free leg opens to the side', 'keep both hips facing the floor', 'die Hüfte des freien Beins dreht nach außen auf', 'beide Hüften zum Boden zeigen lassen'],
           ['bending the standing knee into a squat', 'keep a soft but fixed knee and push the hips back', 'das Standbein in eine Kniebeuge beugen', 'das Knie leicht gebeugt fixieren und die Hüfte nach hinten schieben']] },
    hip_hinge: { v: 's', r: 1, sym: false, p: [['stick']],
      k: [[0, 49.7, 90, 0, 1.5, 3, -1.5, 3, -7, 5, -7, -24],
          [-12, 46, 35, 0, 1.5, 3, -1.5, 3, -7, 5, -7, -24]],
      alt: ['pushing the hips back with a stick along the spine', 'die Hüfte mit einem Stab am Rücken nach hinten schieben'],
      st: [['Hold a stick along your back: one hand behind the neck, one at the lower back.', 'Einen Stab am Rücken halten: eine Hand hinter dem Nacken, eine am unteren Rücken.'],
           ['The stick touches the back of the head, the upper back and the tailbone.', 'Der Stab berührt Hinterkopf, oberen Rücken und Steißbein.'],
           ['Soft knees: push the hips back and lean forward until the hamstrings pull.', 'Knie leicht gebeugt: die Hüfte nach hinten schieben und nach vorn neigen, bis die Beinbeuger ziehen.'],
           ['Drive the hips forward to stand up, keeping all three contacts.', 'Die Hüfte nach vorn schieben, um aufzurichten, alle drei Kontaktpunkte bleiben.']],
      mi: [['the stick leaves the head or the tailbone', 'the back is rounding: hinge less deep', 'der Stab verliert den Kontakt zu Kopf oder Steißbein', 'der Rücken rundet sich: weniger tief beugen'],
           ['bending the knees into a squat', 'push the hips back, the shins stay nearly upright', 'die Knie in eine Kniebeuge beugen', 'die Hüfte nach hinten schieben, die Schienbeine bleiben fast senkrecht']] },
    calf_raise: { v: 's', r: 1, s: [['box', 10.5, 30, 14.5]],
      k: [[3, 57.9, 90, 0, 3.25, 11.1, -10, 26, 1.5, -30, 0, -30, 25, null],
          [4.5, 67, 90, 0, 4.84, 20.2, -8.5, 35, 1.5, -30, 0, -30, -45, null]],
      alt: ['rising onto the ball of the foot on a step, then lowering the heel below it', 'auf einer Stufe auf den Fußballen hochdrücken und die Ferse unter die Kante senken'],
      st: [['Stand on one foot with the ball of the foot on the edge of a step; hold on for balance.', 'Auf einem Fuß stehen, Fußballen auf der Stufenkante; zum Gleichgewicht festhalten.'],
           ['Let the heel sink below the step until the calf stretches.', 'Die Ferse unter die Kante sinken lassen, bis die Wade dehnt.'],
           ['Rise as high as you can onto the ball of the foot.', 'So hoch wie möglich auf den Fußballen drücken.'],
           ['Lower slowly, about 3 seconds; switch legs after the set.', 'Langsam absenken, etwa 3 Sekunden; nach dem Satz das Bein wechseln.']],
      mi: [['bouncing at the bottom', 'pause briefly in the stretch', 'unten abfedern', 'kurz in der Dehnung halten'],
           ['only half the range', 'go from the full stretch to the full rise', 'nur die halbe Bewegung', 'von der vollen Dehnung bis ganz nach oben gehen'],
           ['the ankle rolls out onto the little toe', 'press through the big toe', 'der Knöchel kippt auf den kleinen Zeh', 'über den großen Zeh drücken']] },
    push_up: { v: 's', s: [['mat', -76, 10]],
      k: [[-25.5, 23.3, 18.9, 0, -69.8, 8.1, -69.8, 8.1, 1.5, 1.5, 0.5, 1.5],
          [-23.3, 15, 8.5, 0, -69.8, 8.1, -69.8, 8.1, 1.5, 1.5, 0.5, 1.5]],
      alt: ['lowering the chest to the floor and pressing back up', 'die Brust zum Boden senken und wieder hochdrücken'],
      st: [['Hands a little wider than the shoulders, body in one line from head to heels.', 'Hände etwas breiter als die Schultern, Körper in einer Linie von Kopf bis Fersen.'],
           ['Brace the trunk and squeeze the glutes.', 'Rumpf und Gesäß anspannen.'],
           ['Lower the chest toward the floor, elbows about 45 degrees from the body.', 'Die Brust Richtung Boden senken, Ellbogen etwa 45 Grad vom Körper.'],
           ['Press back up and breathe out; hands on a bench make it easier.', 'Wieder hochdrücken und ausatmen; Hände auf einer Bank machen es leichter.']],
      mi: [['the hips sag', 'tense the glutes and belly and keep the line', 'die Hüfte hängt durch', 'Gesäß und Bauch anspannen und die Linie halten'],
           ['the elbows flare out wide', 'keep them at about 45 degrees', 'die Ellbogen gehen weit nach außen', 'sie bei etwa 45 Grad halten'],
           ['going only half-way down', 'lower until the chest is close to the floor, or use a bench', 'nur halb nach unten gehen', 'absenken, bis die Brust nah am Boden ist, oder eine Bank nutzen']] },
    row: { v: 's', s: [['bench', -40, 24, 70]], p: [['db', 'hN', 0, 0]],
      k: [[-10, 48, 5, 0, -4, 3, -32, 27, 17, 21, 18, 25, null, 182],
          [-10, 48, 5, 0, -4, 3, -32, 27, -2, 47, 18, 25, null, 182]],
      alt: ['pulling the weight from a straight arm up to the hip', 'das Gewicht vom gestreckten Arm zur Hüfte ziehen'],
      st: [['One knee and one hand on a bench, the other foot on the floor; back flat.', 'Ein Knie und eine Hand auf der Bank, der andere Fuß am Boden; Rücken gerade.'],
           ['Let the weight hang from a straight arm under the shoulder.', 'Das Gewicht am gestreckten Arm unter der Schulter hängen lassen.'],
           ['Pull the elbow back toward the hip and squeeze the shoulder blade.', 'Den Ellbogen Richtung Hüfte ziehen und das Schulterblatt anziehen.'],
           ['Lower slowly to a straight arm; switch sides after the set.', 'Langsam bis zum gestreckten Arm absenken; nach dem Satz die Seite wechseln.']],
      mi: [['twisting the torso to lift the weight', 'keep the shoulders and hips square to the floor', 'den Oberkörper aufdrehen, um das Gewicht zu heben', 'Schultern und Hüfte parallel zum Boden halten'],
           ['pulling the hand toward the chest', 'lead with the elbow toward the hip', 'mit der Hand zur Brust ziehen', 'mit dem Ellbogen zur Hüfte führen'],
           ['shrugging the shoulder to the ear', 'pull the shoulder blade down and back', 'die Schulter zum Ohr ziehen', 'das Schulterblatt nach hinten unten ziehen']] },
    hip_flexor: { v: 's', r: 1, s: [['mat', -40, 35]],
      k: [[-4, 28, 90, 0, 22, 3, -26, 4, 3, -25, 2, -25, null, 182],
          [2, 27, 92, 0, 22, 3, -26, 4, 3, -25, 2, -25, null, 182]],
      alt: ['shifting forward in a kneeling lunge to open the front of the hip', 'im knienden Ausfallschritt nach vorn schieben, die vordere Hüfte öffnet sich'],
      st: [['Kneel on one knee on a mat or cushion, the other foot flat in front.', 'Auf ein Knie gehen, auf Matte oder Kissen, der andere Fuß steht flach vorn.'],
           ['Tuck the pelvis: tail under, glute of the back leg tensed.', 'Das Becken aufrichten: Steiß nach unten, Gesäß des hinteren Beins angespannt.'],
           ['Shift the hips forward until you feel a stretch at the front of the back hip.', 'Die Hüfte nach vorn schieben, bis vorn an der hinteren Hüfte eine Dehnung spürbar ist.'],
           ['Hold and breathe calmly; switch sides.', 'Halten und ruhig atmen; die Seite wechseln.']],
      mi: [['arching the lower back to go further', 'keep the pelvis tucked; the stretch comes from the tuck', 'ins Hohlkreuz gehen, um weiter zu kommen', 'das Becken aufgerichtet lassen; die Dehnung kommt aus dem Aufrichten'],
           ['the front knee drifts far past the toes', 'shift the hips, not the knee', 'das vordere Knie schiebt weit über die Zehen', 'die Hüfte schieben, nicht das Knie']] },
    hip_switch: { v: 'f',
      k: [[0, 8, 90, 0, -22, 3, -18, 3, -4, 24, 4, 24, 190, 350],
          [0, 8, 90, 0, -26, 3, 26, 3, -4, 24, 4, 24, 190, 350],
          [0, 8, 90, 0, 18, 3, 22, 3, -4, 24, 4, 24, 190, 350]],
      o: [{ kN: [-27, 4], kF: [2, 3] }, { kN: [-14, 26], kF: [14, 26] }, { kN: [-2, 3], kF: [27, 4] }],
      alt: ['switching both knees from one side to the other while seated, seen from the front', 'im Sitzen beide Knie von einer Seite zur anderen wechseln, von vorn gesehen'],
      st: [['Sit on the floor, feet wide, knees bent about 90 degrees.', 'Auf den Boden setzen, Füße weit auseinander, Knie etwa 90 Grad gebeugt.'],
           ['Sit tall; arms forward, or hands lightly behind you if needed.', 'Aufrecht sitzen; Arme nach vorn oder die Hände bei Bedarf leicht hinter dem Körper.'],
           ['Let both knees fall to one side until both legs form a 90-degree angle.', 'Beide Knie zu einer Seite fallen lassen, bis beide Beine einen 90-Grad-Winkel bilden.'],
           ['Lift them through the middle and lower them to the other side.', 'Über die Mitte anheben und zur anderen Seite ablegen.']],
      mi: [['slumping back onto the hands', 'sit tall and use the hands only as long as you need them', 'zurück auf die Hände sacken', 'aufrecht sitzen und die Hände nur so lange nutzen wie nötig'],
           ['forcing the range', 'move only as far as it stays comfortable', 'die Bewegung erzwingen', 'nur so weit gehen, wie es angenehm bleibt']] },
    thoracic_rotation: { v: 't',
      k: [[0, 30, 180, 0, 3, 14, 3, 18, -13, 4, -8, 7, 200, 200],
          [0, 30, 180, 0, 3, 14, 3, 18, -27, 60.5, -8, 7, 200, 200],
          [0, 30, 180, 0, 3, 14, 3, 18, -53, 45, -8, 7, 200, 200]],
      o: [{ kN: [19, 14], kF: [20, 18] }, { kN: [19, 14], kF: [20, 18] }, { kN: [19, 14], kF: [20, 18] }],
      alt: ['opening the top arm from the front to the back while lying on the side', 'in Seitenlage den oberen Arm von vorn nach hinten öffnen'],
      st: [['Lie on your side, knees bent and stacked, arms straight in front at shoulder height.', 'Auf die Seite legen, Knie gebeugt und übereinander, Arme gestreckt vor dem Körper auf Schulterhöhe.'],
           ['Keep the knees together on the floor.', 'Die Knie zusammen am Boden lassen.'],
           ['Open the top arm in an arc to the other side and follow the hand with your eyes.', 'Den oberen Arm im Bogen zur anderen Seite öffnen und der Hand mit den Augen folgen.'],
           ['Breathe out as you open and return slowly; switch sides after the set.', 'Beim Öffnen ausatmen und langsam zurück; nach dem Satz die Seite wechseln.']],
      mi: [['the knees lift off the floor', 'keep them stacked and down; only the upper back turns', 'die Knie heben vom Boden ab', 'sie übereinander unten lassen; nur der obere Rücken dreht'],
           ['forcing the arm to the floor', 'open only as far as the upper back turns', 'den Arm auf den Boden zwingen', 'nur so weit öffnen, wie der obere Rücken mitdreht']] },
    cat_cow: { v: 's', s: [['mat', -40, 45]],
      k: [[0, 26, 12.85, -30, -23, 3, -24, 3, 27.3, 1.5, 26.3, 1.5, 182, 182, 6],
          [0, 26, 12.85, 25, -23, 3, -24, 3, 27.3, 1.5, 26.3, 1.5, 182, 182, -5]],
      alt: ['rounding and arching the back on all fours', 'im Vierfüßlerstand den Rücken runden und durchhängen lassen'],
      st: [['On all fours: hands under the shoulders, knees under the hips.', 'Vierfüßlerstand: Hände unter den Schultern, Knie unter der Hüfte.'],
           ['Breathing out, round the back up and tuck the chin and the tail.', 'Mit dem Ausatmen den Rücken nach oben runden, Kinn und Steiß einrollen.'],
           ['Breathing in, let the belly sink, lift the chest and look slightly forward.', 'Mit dem Einatmen den Bauch sinken lassen, die Brust heben und leicht nach vorn schauen.'],
           ['Move slowly through the whole spine.', 'Langsam durch die ganze Wirbelsäule bewegen.']],
      mi: [['moving only the neck or the lower back', 'let the movement travel through the whole spine', 'nur den Nacken oder den unteren Rücken bewegen', 'die Bewegung durch die ganze Wirbelsäule laufen lassen'],
           ['rushing', 'match the movement to slow breathing', 'hetzen', 'die Bewegung an ruhiges Atmen koppeln']] },
    bw_squat: { v: 's', r: 1, s: [['box', -26, 20, 21]],
      k: [[0, 49.7, 90, 0, 1.5, 3, -1.5, 3, 29, 0, 28, 0],
          [-14, 25, 55, -10, 1.5, 3, -1.5, 3, 29, 0, 28, 0]],
      alt: ['sitting back to a box and standing up again', 'nach hinten auf eine Box setzen und wieder aufstehen'],
      st: [['Stand in front of a chair or box, feet hip-width, arms forward.', 'Vor einen Stuhl oder eine Box stellen, Füße hüftbreit, Arme nach vorn.'],
           ['Push the hips back and lower until you just touch the box.', 'Die Hüfte nach hinten schieben und absenken, bis du die Box gerade berührst.'],
           ['Keep the weight on the whole foot and the chest up.', 'Das Gewicht auf dem ganzen Fuß lassen, Brust aufrecht.'],
           ['Stand up without rocking; breathe out on the way up.', 'Ohne Schwung aufstehen; beim Aufstehen ausatmen.']],
      mi: [['dropping onto the box', 'touch it lightly and stay tense', 'auf die Box plumpsen', 'sie nur leicht berühren und angespannt bleiben'],
           ['rocking forward to stand up', 'lean forward a little first and push through the heels', 'mit Schwung nach vorn aufstehen', 'vorher etwas vorlehnen und über die Fersen drücken'],
           ['the knees cave inward', 'push them out over the toes', 'die Knie fallen nach innen', 'sie über die Zehen nach außen schieben']] },
    back_squat: { v: 's', r: 1, p: [['bb', '~sh', -5, 1, 6]],
      k: [[0, 49.7, 90, 0, 1.5, 3, -1.5, 3, -2, 1, -2.5, 1],
          [-15, 25, 50, -15, 1.5, 3, -1.5, 3, -2, 1, -2.5, 1]],
      alt: ['squatting with a barbell on the upper back', 'Kniebeuge mit der Langhantel auf dem oberen Rücken'],
      st: [['Set the bar in the rack at chest height; step under it with the bar on the upper back, not the neck.', 'Die Stange im Ständer auf Brusthöhe einhängen; darunter treten, Stange auf dem oberen Rücken, nicht auf dem Nacken.'],
           ['Stand up with it, take two steps back, feet about shoulder-width.', 'Mit der Stange aufrichten, zwei Schritte zurück, Füße etwa schulterbreit.'],
           ['Breathe in and brace, then sit down to just above parallel, knees over the toes.', 'Einatmen und den Rumpf anspannen, dann bis knapp über parallel absenken, Knie über den Zehen.'],
           ['Drive up through the whole foot; set the safety bars of the rack.', 'Über den ganzen Fuß kraftvoll hochdrücken; die Sicherheitsablagen des Ständers einstellen.']],
      mi: [['the hips shoot up first out of the bottom', 'drive the chest and hips up together', 'die Hüfte schießt unten zuerst hoch', 'Brust und Hüfte gemeinsam hochdrücken'],
           ['the knees cave inward', 'push them out over the toes', 'die Knie fallen nach innen', 'sie über die Zehen nach außen schieben'],
           ['losing the brace at the bottom', 'hold the breath and tension until you are past the hardest part', 'unten die Rumpfspannung verlieren', 'Luft und Spannung halten, bis die schwerste Stelle geschafft ist']] },
    leg_press: { v: 's', s: [['l', -4, 16, -30, 44], ['r', -10, 12, 18, 3, 1], ['l', 0, 12, 0, 0], ['l', -8, 0, 8, 0]], p: [['seg', 'aN', 2.5, 2.5, 135, 26]],
      k: [[0, 20, 135, 0, 35.5, 49.8, 35.5, 49.8, 2, 20, 1, 20, 125, 125],
          [0, 20, 135, 0, 22.5, 36.8, 22.5, 36.8, 2, 20, 1, 20, 125, 125]],
      alt: ['lowering the sled until the knees bend to about 90 degrees and pressing it back', 'den Schlitten absenken, bis die Knie etwa 90 Grad gebeugt sind, und zurückdrücken'],
      st: [['Sit with the back and hips flat against the seat, feet hip-width in the middle of the plate.', 'Rücken und Hüfte flach am Sitz, Füße hüftbreit in der Mitte der Platte.'],
           ['Release the safety catches and hold the side handles.', 'Die Sicherungen lösen und die seitlichen Griffe halten.'],
           ['Lower the sled until the knees bend to about 90 degrees.', 'Den Schlitten absenken, bis die Knie etwa 90 Grad gebeugt sind.'],
           ['Press back up without locking the knees.', 'Wieder hochdrücken, ohne die Knie durchzustrecken.']],
      mi: [['the lower back lifts off the seat at the bottom', 'lower the sled less far', 'unten hebt der untere Rücken vom Sitz ab', 'den Schlitten weniger tief absenken'],
           ['snapping the knees straight at the top', 'stop just before full extension', 'oben die Knie ruckartig durchstrecken', 'kurz vor der vollen Streckung stoppen'],
           ['the heels lift off the plate', 'press through the whole foot', 'die Fersen heben von der Platte ab', 'über den ganzen Fuß drücken']] },
    reverse_lunge: { v: 's', r: 1,
      k: [[0, 49.7, 90, 0, 1.5, 3, -1.5, 3, 1.5, -30, 0, -30],
          [-21, 27, 90, 0, 1.5, 3, -44, 6, 1.5, -30, 0, -30, null, -40]],
      alt: ['stepping back into a lunge and returning to standing', 'nach hinten in den Ausfallschritt treten und zurück in den Stand'],
      st: [['Stand tall, feet hip-width, weights at your sides if you use them.', 'Aufrecht stehen, Füße hüftbreit, Gewichte seitlich, falls du welche nutzt.'],
           ['Take a long step back and lower the back knee toward the floor.', 'Einen langen Schritt nach hinten machen und das hintere Knie Richtung Boden senken.'],
           ['Keep the front shin about upright and the torso tall.', 'Das vordere Schienbein etwa senkrecht und den Oberkörper aufrecht halten.'],
           ['Push up through the front heel and step back to standing.', 'Über die vordere Ferse hochdrücken und zurück in den Stand treten.']],
      mi: [['the step back is too short', 'step long enough for both knees to bend to about 90 degrees', 'der Schritt nach hinten ist zu kurz', 'so weit treten, dass beide Knie etwa 90 Grad gebeugt sind'],
           ['the front knee caves in', 'keep it over the middle of the foot', 'das vordere Knie fällt nach innen', 'es über der Fußmitte halten'],
           ['banging the knee on the floor', 'lower under control and stop just above it', 'das Knie auf den Boden schlagen', 'kontrolliert absenken und knapp darüber stoppen']] },
    db_rdl: { v: 's', p: [['db', 'hN', 0, 0]],
      k: [[0, 49.5, 90, 0, 1.5, 3, -1.5, 3, 3, 47, 2, 47],
          [-16, 46, 15, 0, 1.5, 3, -1.5, 3, 10, 23, 9, 23]],
      alt: ['hinging forward with the weights close to the legs', 'nach vorn neigen, die Gewichte nah an den Beinen'],
      st: [['Stand hip-width, weights in front of the thighs, knees soft.', 'Hüftbreit stehen, Gewichte vor den Oberschenkeln, Knie leicht gebeugt.'],
           ['Push the hips back; the weights slide down along the legs.', 'Die Hüfte nach hinten schieben; die Gewichte gleiten an den Beinen entlang nach unten.'],
           ['Keep the back flat and stop when the hamstrings pull, usually just below the knee.', 'Den Rücken gerade halten und stoppen, wenn die Beinbeuger ziehen, meist knapp unter dem Knie.'],
           ['Drive the hips forward to stand up and squeeze the glutes.', 'Die Hüfte nach vorn schieben, um aufzurichten, und das Gesäß anspannen.']],
      mi: [['the back rounds to reach lower', 'keep it flat and stop where the hamstrings pull', 'der Rücken rundet sich, um tiefer zu kommen', 'ihn gerade halten und stoppen, wo die Beinbeuger ziehen'],
           ['bending the knees into a squat', 'keep the knees soft but fixed and push the hips back', 'die Knie in eine Kniebeuge beugen', 'die Knie leicht gebeugt fixieren und die Hüfte nach hinten schieben'],
           ['the weights drift away from the legs', 'keep them close, almost touching', 'die Gewichte wandern von den Beinen weg', 'sie nah an den Beinen halten, fast berührend']] },
    bb_rdl: { v: 's', p: [['bb', 'hM', 0, 0]],
      k: [[0, 49.5, 90, 0, 1.5, 3, -1.5, 3, 3, 47, 2, 47],
          [-15, 46, 20, 0, 1.5, 3, -1.5, 3, 9, 25, 8, 25]],
      alt: ['hinging forward with the barbell sliding along the legs', 'nach vorn neigen, die Langhantel gleitet an den Beinen entlang'],
      st: [['Hold the bar just outside the thighs, feet hip-width, knees soft.', 'Die Stange knapp außerhalb der Oberschenkel greifen, Füße hüftbreit, Knie leicht gebeugt.'],
           ['Pull the shoulders back lightly and brace.', 'Die Schultern leicht nach hinten ziehen und den Rumpf anspannen.'],
           ['Push the hips back; the bar slides down the thighs, back flat.', 'Die Hüfte nach hinten schieben; die Stange gleitet die Oberschenkel hinunter, Rücken gerade.'],
           ['Stop when the hamstrings pull and drive the hips forward to stand up.', 'Stoppen, wenn die Beinbeuger ziehen, und die Hüfte zum Aufrichten nach vorn schieben.']],
      mi: [['the back rounds at the bottom', 'stop higher with a flat back', 'der Rücken rundet sich unten', 'mit geradem Rücken höher stoppen'],
           ['bending the knees into a squat', 'push the hips back; the shins stay nearly upright', 'die Knie in eine Kniebeuge beugen', 'die Hüfte nach hinten schieben; die Schienbeine bleiben fast senkrecht'],
           ['the bar drifts away from the legs', 'keep it in contact with the thighs', 'die Stange wandert von den Beinen weg', 'sie in Kontakt mit den Oberschenkeln halten']] },
    kb_swing: { v: 's', rep: 2000, p: [['kb', 'hM', 0, 0]],
      k: [[-14, 44, 20, 0, 1.5, 3, -1.5, 3, -6, 30, -7, 30],
          [0, 49.7, 92, 0, 1.5, 3, -1.5, 3, 29, 73.5, 28, 73.5]],
      alt: ['swinging the kettlebell from between the legs to chest height', 'die Kettlebell zwischen den Beinen nach hinten und auf Brusthöhe schwingen'],
      st: [['Stand a little wider than hip-width, kettlebell on the floor in front of you.', 'Etwas breiter als hüftbreit stehen, die Kettlebell vor dir am Boden.'],
           ['Hinge, grab the bell and hike it back between the thighs.', 'In der Hüfte beugen, die Glocke greifen und zwischen den Oberschenkeln nach hinten schwingen.'],
           ['Snap the hips forward and stand tall; the bell floats to chest height.', 'Die Hüfte explosiv nach vorn bringen und aufrecht stehen; die Glocke schwebt auf Brusthöhe.'],
           ['Let it fall back into the next hinge; breathe out sharply at the top.', 'Sie in die nächste Beugung zurückfallen lassen; oben kräftig ausatmen.']],
      mi: [['lifting the bell with the arms', 'let the hips drive it; the arms only guide', 'die Glocke mit den Armen heben', 'die Hüfte arbeiten lassen; die Arme führen nur'],
           ['squatting instead of hinging', 'push the hips back; the knees bend only a little', 'in die Hocke gehen statt in der Hüfte zu beugen', 'die Hüfte nach hinten schieben; die Knie beugen sich nur leicht'],
           ['leaning back at the top', 'finish standing straight, glutes tight', 'oben nach hinten lehnen', 'gerade stehend abschließen, Gesäß fest']] },
    hip_thrust: { v: 's', s: [['bench', -52, 24, 26]], p: [['db', 'hM', 0, 3]],
      k: [[-2, 12, 147.5, 0, 24, 3, 22.5, 3, 0, 18, -1, 18],
          [2.2, 26.5, 180, 0, 24, 3, 22.5, 3, 2.2, 32, 1.2, 32]],
      alt: ['driving the hips up with the upper back on a bench', 'die Hüfte mit dem oberen Rücken auf der Bank hochdrücken'],
      st: [['Sit on the floor with the shoulder blades against a bench, a weight on the hips (padded).', 'Auf den Boden setzen, Schulterblätter an der Bank, ein Gewicht auf der Hüfte (gepolstert).'],
           ['Feet flat, about hip-width, placed so the shins are upright at the top.', 'Füße flach, etwa hüftbreit, so gestellt, dass die Schienbeine oben senkrecht sind.'],
           ['Chin tucked, drive through the heels until the body is level from knees to shoulders.', 'Kinn leicht eingezogen, über die Fersen hochdrücken, bis der Körper von den Knien bis zu den Schultern waagerecht ist.'],
           ['Squeeze the glutes for a second and lower under control.', 'Eine Sekunde das Gesäß anspannen und kontrolliert absenken.']],
      mi: [['arching the lower back at the top', 'keep the ribs down and finish with the glutes', 'oben ins Hohlkreuz gehen', 'die Rippen unten halten und mit dem Gesäß abschließen'],
           ['the feet are too far away or too close', 'place them so the shins are upright at the top', 'die Füße stehen zu weit weg oder zu nah', 'sie so stellen, dass die Schienbeine oben senkrecht sind'],
           ['the knees fall inward', 'keep them in line with the feet', 'die Knie fallen nach innen', 'sie in Linie mit den Füßen halten']] },
    ball_curl: { v: 's', p: [['ball', 'aN', 0, -15.7, 14]],
      k: [[0, 16, 197, -17, 44.7, 29.7, 44.7, 29.7, 4.5, 2.5, 4.5, 2.5],
          [-3.1, 22.3, 212, -32, 20, 29.7, 20, 29.7, 4.5, 2.5, 4.5, 2.5]],
      alt: ['rolling the ball in with the heels while the hips stay up', 'den Ball mit den Fersen heranrollen, die Hüfte bleibt oben'],
      st: [['Lie on your back, heels on a Swiss ball, arms on the floor.', 'Auf den Rücken legen, Fersen auf dem Gymnastikball, Arme am Boden.'],
           ['Lift the hips until the body is straight from shoulders to heels.', 'Die Hüfte heben, bis der Körper von den Schultern bis zu den Fersen gerade ist.'],
           ['Pull the heels in and roll the ball toward you; the hips stay up.', 'Die Fersen heranziehen und den Ball zu dir rollen; die Hüfte bleibt oben.'],
           ['Roll it out slowly to straight legs.', 'Ihn langsam wieder bis zu gestreckten Beinen herausrollen.']],
      mi: [['the hips drop while the ball rolls', 'keep them lifted the whole time', 'die Hüfte sinkt beim Rollen ab', 'sie die ganze Zeit oben halten'],
           ['rolling out fast', 'roll out slowly; that is half the work', 'schnell herausrollen', 'langsam herausrollen; das ist die halbe Arbeit']] },
    incline_push_up: { v: 's', s: [['bench', -4, 24, 34]],
      k: [[-21.2, 37.2, 38.4, 0, -58, 8, -58, 8, 0, 25, -1, 25],
          [-13.5, 23.3, 18.9, 0, -57.6, 8, -57.6, 8, 0, 25, -1, 25]],
      alt: ['lowering the chest to the edge of a bench and pressing up', 'die Brust zur Bankkante senken und hochdrücken'],
      st: [['Hands on the edge of a bench, table or wall, a little wider than the shoulders.', 'Hände auf die Kante einer Bank, eines Tisches oder an die Wand, etwas breiter als die Schultern.'],
           ['Walk the feet back until the body is in one line.', 'Mit den Füßen zurückgehen, bis der Körper in einer Linie ist.'],
           ['Lower the chest to the edge, elbows about 45 degrees from the body.', 'Die Brust zur Kante senken, Ellbogen etwa 45 Grad vom Körper.'],
           ['Press back up; a lower surface makes it harder.', 'Wieder hochdrücken; eine niedrigere Fläche macht es schwerer.']],
      mi: [['the hips sag or pike', 'keep head, hips and heels in one line', 'die Hüfte hängt durch oder knickt ein', 'Kopf, Hüfte und Fersen in einer Linie halten'],
           ['the elbows flare out wide', 'keep them at about 45 degrees', 'die Ellbogen gehen weit nach außen', 'sie bei etwa 45 Grad halten']] },
    db_bench: { v: 's', s: [['bench', -45, 24, 58]], p: [['db', 'hN', 0, 0]],
      k: [[0, 30, 180, 0, 22, 3, 20.5, 3, -27, 60, -28, 60],
          [0, 30, 180, 0, 22, 3, 20.5, 3, -25, 38, -26, 38]],
      alt: ['lowering the dumbbells to the chest and pressing them up', 'die Kurzhanteln zur Brust senken und hochdrücken'],
      st: [['Lie on a bench, feet flat on the floor, dumbbells above the chest.', 'Auf die Bank legen, Füße flach am Boden, Kurzhanteln über der Brust.'],
           ['Pull the shoulder blades back and down.', 'Die Schulterblätter nach hinten unten ziehen.'],
           ['Lower the dumbbells to the sides of the chest, elbows about 45 degrees from the body.', 'Die Kurzhanteln seitlich zur Brust senken, Ellbogen etwa 45 Grad vom Körper.'],
           ['Press up and breathe out.', 'Hochdrücken und ausatmen.']],
      mi: [['the elbows flare out to 90 degrees', 'keep them at about 45 degrees', 'die Ellbogen gehen auf 90 Grad nach außen', 'sie bei etwa 45 Grad halten'],
           ['the shoulders roll forward at the top', 'keep the shoulder blades back on the bench', 'die Schultern rollen oben nach vorn', 'die Schulterblätter hinten auf der Bank lassen'],
           ['the hips lift off the bench', 'keep the glutes on the bench and the feet planted', 'die Hüfte hebt von der Bank ab', 'das Gesäß auf der Bank und die Füße fest am Boden lassen']] },
    db_press: { v: 's', p: [['db', 'hN', 0, 0]],
      k: [[0, 49.7, 90, 0, 1.5, 3, -1.5, 3, 6, 80, 5, 80],
          [0, 49.7, 90, 0, 1.5, 3, -1.5, 3, 1, 107, 0, 107]],
      alt: ['pressing the dumbbells from the shoulders to overhead', 'die Kurzhanteln von den Schultern über den Kopf drücken'],
      st: [['Stand hip-width, dumbbells at the shoulders, palms forward or facing in.', 'Hüftbreit stehen, Kurzhanteln an den Schultern, Handflächen nach vorn oder zueinander.'],
           ['Brace the trunk: ribs down, glutes tight.', 'Den Rumpf anspannen: Rippen unten, Gesäß fest.'],
           ['Press straight up until the arms are straight next to the ears.', 'Gerade nach oben drücken, bis die Arme gestreckt neben den Ohren sind.'],
           ['Lower under control to the shoulders.', 'Kontrolliert zu den Schultern absenken.']],
      mi: [['arching the lower back as the weights go up', 'keep the ribs down and the glutes tight, with a lighter weight if needed', 'beim Drücken ins Hohlkreuz gehen', 'Rippen unten und Gesäß fest halten, notfalls mit leichterem Gewicht'],
           ['pressing forward instead of up', 'finish with the weights over the shoulders', 'nach vorn statt nach oben drücken', 'mit den Gewichten über den Schultern abschließen'],
           ['shrugging the shoulders to the ears', 'keep the neck long', 'die Schultern zu den Ohren ziehen', 'den Nacken lang lassen']] },
    band_row: { v: 's', s: [['post', 56, 82]], p: [['band', 55, 72, 'hM', 0, 0]],
      k: [[0, 48, 88, 0, 2, 3, -1, 3, 29, 72, 28, 72],
          [0, 48, 92, 0, 2, 3, -1, 3, 6, 68, 5, 68]],
      alt: ['pulling the band from straight arms to the ribs', 'das Band aus gestreckten Armen zu den Rippen ziehen'],
      st: [['Anchor the band at chest height and step back until it is tight.', 'Das Band auf Brusthöhe befestigen und zurücktreten, bis es gespannt ist.'],
           ['Stand tall, knees soft, arms straight in front.', 'Aufrecht stehen, Knie leicht gebeugt, Arme gestreckt nach vorn.'],
           ['Pull the elbows back past the ribs and squeeze the shoulder blades.', 'Die Ellbogen an den Rippen vorbei nach hinten ziehen und die Schulterblätter zusammenziehen.'],
           ['Return slowly to straight arms.', 'Langsam zu gestreckten Armen zurück.']],
      mi: [['leaning back to pull', 'stay upright, and step closer if the band is too strong', 'zum Ziehen nach hinten lehnen', 'aufrecht bleiben und näher herangehen, wenn das Band zu stark ist'],
           ['shrugging the shoulders', 'pull the shoulder blades down and back', 'die Schultern hochziehen', 'die Schulterblätter nach hinten unten ziehen'],
           ['letting the band snap back', 'control the way back', 'das Band zurückschnellen lassen', 'den Rückweg kontrollieren']] },
    trx_row: { v: 's', s: [['l', 24, 104, 44, 104], ['c', 34, 104, 1.8, 1]], p: [['strap', 34, 104, 'hM', 0, 0]],
      k: [[-10.1, 38.8, 130, 0, 20, 3, 18.5, 3, -5.5, 80.7, -6.5, 80.7],
          [4, 47, 110, 0, 20, 3, 18.5, 3, 1, 76.4, 0, 76.4]],
      alt: ['pulling the chest up to the handles from a lean back', 'aus der Rücklage die Brust zu den Griffen ziehen'],
      st: [['Hold the handles, walk the feet forward and lean back with straight arms.', 'Die Griffe halten, mit den Füßen nach vorn gehen und mit gestreckten Armen zurücklehnen.'],
           ['Body straight from head to heels, glutes tight.', 'Körper gerade von Kopf bis Fersen, Gesäß fest.'],
           ['Pull the chest to the handles, elbows close to the body.', 'Die Brust zu den Griffen ziehen, Ellbogen nah am Körper.'],
           ['Lower slowly; the further forward the feet, the harder it is.', 'Langsam absenken; je weiter vorn die Füße stehen, desto schwerer.']],
      mi: [['the hips sag', 'keep the body in one straight line', 'die Hüfte hängt durch', 'den Körper in einer geraden Linie halten'],
           ['pulling with the chin pushed forward', 'lead with the chest, neck long', 'mit vorgerecktem Kinn ziehen', 'mit der Brust führen, Nacken lang']] },
    cable_row: { v: 's', s: [['box', -12, 22, 11], ['l', 46, 6, 46, 26], ['post', 52, 34]], p: [['cable', 52, 30, 'hM', 0, 0]],
      k: [[0, 14, 80, 0, 40, 14, 38.5, 14, 34.5, 41, 33.5, 41, 80, 80],
          [0, 14, 95, 0, 40, 14, 38.5, 14, 6, 34, 5, 34, 80, 80]],
      alt: ['pulling the handle from straight arms to the belly while seated', 'im Sitzen den Griff aus gestreckten Armen zum Bauch ziehen'],
      st: [['Sit tall, feet on the plate, knees slightly bent.', 'Aufrecht sitzen, Füße auf der Platte, Knie leicht gebeugt.'],
           ['Arms straight; let the shoulders reach forward a little.', 'Arme gestreckt; die Schultern etwas nach vorn lassen.'],
           ['Pull the handle to the belly and squeeze the shoulder blades.', 'Den Griff zum Bauch ziehen und die Schulterblätter zusammenziehen.'],
           ['Return slowly; the torso stays almost still.', 'Langsam zurück; der Oberkörper bleibt fast ruhig.']],
      mi: [['rocking the torso back and forth', 'keep the trunk nearly still and use a lighter weight', 'mit dem Oberkörper vor und zurück schwingen', 'den Rumpf fast ruhig halten und ein leichteres Gewicht nehmen'],
           ['rounding the back as the arms reach forward', 'sit tall; only the shoulders move forward', 'beim Vorstrecken den Rücken runden', 'aufrecht sitzen; nur die Schultern gehen nach vorn'],
           ['shrugging at the end of the pull', 'pull the shoulder blades down and back', 'am Ende des Zugs die Schultern hochziehen', 'die Schulterblätter nach hinten unten ziehen']] },
    lat_pulldown: { v: 's', s: [['box', -12, 22, 21], ['r', 18, 30, 10, 4, 1]], p: [['bar', 'hM', 0, 0], ['cable', 6, 112, 'hM', 0, 0]],
      k: [[0, 26, 90, 0, 24, 3, 22.5, 3, 3, 83.5, 2, 83.5],
          [0, 26, 100, 0, 24, 3, 22.5, 3, 4, 60, 3, 60]],
      alt: ['pulling the bar from overhead to the upper chest', 'die Stange von oben zur oberen Brust ziehen'],
      st: [['Thighs under the pads, grip the bar a little wider than the shoulders.', 'Oberschenkel unter den Polstern, die Stange etwas breiter als schulterbreit greifen.'],
           ['Lean back slightly, chest up.', 'Leicht nach hinten lehnen, Brust raus.'],
           ['Pull the bar to the upper chest, elbows down and back.', 'Die Stange zur oberen Brust ziehen, Ellbogen nach unten und hinten.'],
           ['Let it rise slowly until the arms are straight.', 'Sie langsam nach oben lassen, bis die Arme gestreckt sind.']],
      mi: [['leaning far back and swinging', 'stay nearly upright and use a weight you can control', 'weit nach hinten lehnen und schwingen', 'fast aufrecht bleiben und ein kontrollierbares Gewicht nutzen'],
           ['pulling the bar behind the neck', 'pull it to the front of the upper chest', 'die Stange hinter den Nacken ziehen', 'sie vor die obere Brust ziehen'],
           ['letting the bar shoot up', 'control the way up', 'die Stange hochschnellen lassen', 'den Weg nach oben kontrollieren']] },
    pull_up: { v: 's', s: [['c', 3, 112, 1.8, 1], ['l', 3, 112, 3, 118], ['l', -18, 118, 24, 118]],
      k: [[0, 54.5, 90, 0, 1, 7.7, -1, 7.7, 3, 112, 2, 112],
          [-6, 71, 90, 0, -4, 24.5, -6, 24.5, 3, 112, 2, 112]],
      alt: ['pulling up from a hang until the chest nears the bar', 'aus dem Hang hochziehen, bis die Brust nah an der Stange ist'],
      st: [['Hang from the bar, hands a little wider than the shoulders.', 'An der Stange hängen, Hände etwas breiter als schulterbreit.'],
           ['Pull the shoulder blades down first, body tense.', 'Zuerst die Schulterblätter nach unten ziehen, Körper angespannt.'],
           ['Pull the chest toward the bar until the chin is above it.', 'Die Brust Richtung Stange ziehen, bis das Kinn darüber ist.'],
           ['Lower slowly to straight arms; a band under the feet or knees can help.', 'Langsam bis zu gestreckten Armen absenken; ein Band unter Füßen oder Knien kann helfen.']],
      mi: [['kicking or swinging to get up', 'keep the legs still and the trunk tense', 'mit Schwung oder Beinkick hochkommen', 'die Beine ruhig und den Rumpf angespannt halten'],
           ['half reps from bent arms', 'start each rep from straight arms', 'halbe Wiederholungen aus gebeugten Armen', 'jede Wiederholung aus gestreckten Armen beginnen'],
           ['reaching up with the chin', 'lead with the chest', 'mit dem Kinn nach oben recken', 'mit der Brust führen']] },
    farmer_carry: { v: 's', r: 1, p: [['kb', 'hN', 0, 0]],
      k: [[0, 47, 90, 0, 12, 3, -12, 4, 1.5, -30, 0, -30, null, -30],
          [0, 47, 90, 0, -12, 4, 12, 3, 1.5, -30, 0, -30, -30, null]],
      alt: ['walking tall with heavy weights at the sides', 'aufrecht mit schweren Gewichten an den Seiten gehen'],
      st: [['Pick up the weights with a flat back, as in a deadlift.', 'Die Gewichte mit geradem Rücken aufheben, wie beim Kreuzheben.'],
           ['Stand tall, shoulders down and back, arms long.', 'Aufrecht stehen, Schultern nach hinten unten, Arme lang.'],
           ['Walk with short, steady steps for the set time.', 'Mit kurzen, ruhigen Schritten die vorgegebene Zeit gehen.'],
           ['Put the weights down with a flat back.', 'Die Gewichte mit geradem Rücken abstellen.']],
      mi: [['the shoulders round forward', 'stand tall, chest proud', 'die Schultern fallen nach vorn', 'aufrecht stehen, Brust raus'],
           ['long, bouncing steps', 'take short, controlled steps', 'lange, federnde Schritte', 'kurze, kontrollierte Schritte machen'],
           ['lifting the weights with a round back', 'hinge at the hips and keep the back flat', 'die Gewichte mit rundem Rücken anheben', 'in der Hüfte beugen und den Rücken gerade halten']] },
    suitcase_carry: { v: 'f', p: [['kb', 'hN', 0, 0]],
      k: [[0, 49.7, 90, 0, -6, 3, 6, 3, -11, 47, 11, 47],
          [0, 49.7, 90, 0, -6, 3, 6, 9, -11, 47, 11, 47]],
      o: [{ kF: [5.5, 26.4] }, { kF: [5.8, 30] }],
      alt: ['walking with a weight in one hand without leaning, seen from the front', 'mit einem Gewicht in einer Hand gehen, ohne zu kippen, von vorn gesehen'],
      st: [['Pick up one weight with a flat back.', 'Ein Gewicht mit geradem Rücken aufheben.'],
           ['Stand tall: shoulders level, the trunk braced against the pull.', 'Aufrecht stehen: Schultern auf gleicher Höhe, den Rumpf gegen den Zug anspannen.'],
           ['Walk with short steps without leaning to either side.', 'Mit kurzen Schritten gehen, ohne zu einer Seite zu kippen.'],
           ['Switch hands after the set time.', 'Nach der vorgegebenen Zeit die Hand wechseln.']],
      mi: [['leaning toward the weight', 'stay upright with the shoulders level', 'zum Gewicht hin kippen', 'aufrecht bleiben, die Schultern auf gleicher Höhe'],
           ['leaning away to balance it', 'brace the trunk and stay straight', 'zur Gegenseite lehnen, um auszugleichen', 'den Rumpf anspannen und gerade bleiben']] },
    ball_rollout: { v: 's', p: [['ball', 'hM', -14, -16.5, 15]],
      k: [[2, 26, 45, 0, -22, 6.5, -22, 6.5, 46, 31.5, 45, 31.5, 182, 182],
          [20, 15.3, 33.7, 0, -22, 6.5, -22, 6.5, 71, 31.5, 70, 31.5, 182, 182]],
      alt: ['rolling the ball forward on the forearms from kneeling', 'kniend den Ball auf den Unterarmen nach vorn rollen'],
      st: [['Kneel in front of a Swiss ball, forearms on the ball.', 'Vor einem Gymnastikball knien, Unterarme auf dem Ball.'],
           ['Brace the trunk, body straight from knees to head.', 'Den Rumpf anspannen, Körper gerade von den Knien bis zum Kopf.'],
           ['Roll the ball forward until the hips start to sag, and no further.', 'Den Ball nach vorn rollen, bis die Hüfte nachzugeben beginnt, und nicht weiter.'],
           ['Pull back with the trunk to the start.', 'Mit dem Rumpf zurück in die Ausgangsposition ziehen.']],
      mi: [['the lower back sags at the far point', 'roll out less far and keep the line', 'der untere Rücken hängt am weitesten Punkt durch', 'weniger weit rollen und die Linie halten'],
           ['pushing the hips back to return', 'pull back with the belly; the body stays straight', 'zum Zurückkommen die Hüfte nach hinten schieben', 'mit dem Bauch zurückziehen; der Körper bleibt gerade']] },
    trx_fallout: { v: 's', s: [['l', 12, 110, 32, 110], ['c', 22, 110, 1.8, 1]], p: [['strap', 22, 110, 'hM', 0, 0]],
      k: [[3.4, 43.5, 60, 0, -20, 4, -20.5, 4, 42.9, 51.9, 41.9, 51.9, -35, -35],
          [13.1, 36.1, 45, 0, -20, 4, -20.5, 4, 53.4, 76.4, 52.4, 76.4, -35, -35]],
      alt: ['leaning into the straps with straight arms reaching forward', 'mit gestreckten Armen in die Schlaufen lehnen und nach vorn greifen'],
      st: [['Face away from the anchor, handles in front at chest height, arms straight.', 'Mit dem Rücken zur Verankerung, Griffe vor der Brust, Arme gestreckt.'],
           ['Lean forward onto the straps, body straight from heels to head.', 'Nach vorn in die Schlaufen lehnen, Körper gerade von den Fersen bis zum Kopf.'],
           ['Let the arms rise overhead as the body falls forward, hips in line.', 'Die Arme über den Kopf steigen lassen, während der Körper nach vorn fällt, Hüfte in Linie.'],
           ['Pull back to the start with straight arms.', 'Mit gestreckten Armen in die Ausgangsposition zurückziehen.']],
      mi: [['the hips sag at the far point', 'reach less far and keep the body straight', 'die Hüfte hängt am weitesten Punkt durch', 'weniger weit greifen und den Körper gerade halten'],
           ['bending the elbows', 'keep the arms straight', 'die Ellbogen beugen', 'die Arme gestreckt halten']] },
    shoulder_tap: { v: 's', sym: false, s: [['mat', -76, 10]],
      k: [[-25.5, 23.3, 18.9, 0, -69.8, 8.1, -69.8, 8.1, 1.5, 1.5, 0.5, 1.5],
          [-25.5, 23.3, 18.9, 0, -69.8, 8.1, -69.8, 8.1, -1, 28, 0.5, 1.5]],
      alt: ['tapping the opposite shoulder from a high plank', 'im hohen Stütz die gegenüberliegende Schulter antippen'],
      st: [['High plank: hands under the shoulders, feet wider than the hips.', 'Hoher Stütz: Hände unter den Schultern, Füße breiter als die Hüfte.'],
           ['Brace the trunk and the glutes.', 'Rumpf und Gesäß anspannen.'],
           ['Lift one hand and tap the opposite shoulder; the hips stay still.', 'Eine Hand heben und die gegenüberliegende Schulter antippen; die Hüfte bleibt ruhig.'],
           ['Put the hand down and switch sides.', 'Die Hand absetzen und die Seite wechseln.']],
      mi: [['the hips rock side to side', 'widen the feet and slow down', 'die Hüfte wackelt hin und her', 'die Füße weiter stellen und langsamer werden'],
           ['the hips sag or pike', 'keep head, hips and heels in one line', 'die Hüfte hängt durch oder knickt ein', 'Kopf, Hüfte und Fersen in einer Linie halten']] },
    pallof: { v: 's', s: [['post', -36, 74]], p: [['band', -34, 68, 'hM', 0, 0]],
      k: [[0, 46, 90, 0, 5, 3, -5, 3, 8, 68, 7, 68],
          [0, 46, 90, 0, 5, 3, -5, 3, 30, 70, 29, 70]],
      alt: ['pressing the hands straight out against a band that pulls from the side', 'die Hände gegen ein seitlich ziehendes Band gerade nach vorn drücken'],
      st: [['Stand side-on to the anchor, band at chest height, hands at the chest.', 'Seitlich zur Verankerung stehen, Band auf Brusthöhe, Hände vor der Brust.'],
           ['Step away until the band is tight; feet hip-width, knees soft.', 'Weggehen, bis das Band gespannt ist; Füße hüftbreit, Knie leicht gebeugt.'],
           ['Press the hands straight out and resist the turn.', 'Die Hände gerade nach vorn drücken und der Drehung widerstehen.'],
           ['Hold briefly and bring them back; switch sides after the set.', 'Kurz halten und zurückführen; nach dem Satz die Seite wechseln.']],
      mi: [['the body turns toward the anchor', 'brace and keep the hips and shoulders square', 'der Körper dreht zur Verankerung', 'anspannen und Hüfte und Schultern gerade halten'],
           ['the hands drift toward the anchor', 'press straight out from the middle of the chest', 'die Hände wandern zur Verankerung', 'gerade aus der Brustmitte nach vorn drücken']] },
    woodchop: { v: 'f', s: [['post', 40, 108]], p: [['band', 40, 104, 'hM', 0, 0]],
      k: [[0, 47, 85, 0, -14, 3, 14, 3, 14, 98, 15, 98, null, null, 0, 0.2],
          [-2, 44, 100, 0, -14, 3, 14, 3, -16, 46, -15, 46, null, null, 0, 0.2]],
      alt: ['pulling the band diagonally from high to low, seen from the front', 'das Band diagonal von oben nach unten ziehen, von vorn gesehen'],
      st: [['Anchor the band high and stand side-on, feet wider than the hips.', 'Das Band hoch befestigen und seitlich stehen, Füße breiter als die Hüfte.'],
           ['Hold the band with both hands above the shoulder nearest the anchor, arms long.', 'Das Band mit beiden Händen über der Schulter auf der Seite der Verankerung halten, Arme lang.'],
           ['Pull diagonally down across the body, turning from the hips and upper back.', 'Diagonal nach unten quer über den Körper ziehen und aus Hüfte und oberem Rücken drehen.'],
           ['Return slowly; switch sides after the set.', 'Langsam zurück; nach dem Satz die Seite wechseln.']],
      mi: [['pulling only with the arms', 'turn the hips and chest with the hands', 'nur mit den Armen ziehen', 'Hüfte und Brust mit den Händen mitdrehen'],
           ['rounding the back at the bottom', 'bend the knees a little and stay long', 'unten den Rücken runden', 'die Knie etwas beugen und lang bleiben']] },
    band_walk: { v: 'f', p: [['bandj', 'kN', 'kF']],
      k: [[0, 44, 90, 0, -10, 3, 10, 3, -2, 62, 2, 62],
          [-4, 44, 90, 0, -22, 3, 10, 3, -6, 62, -2, 62]],
      alt: ['stepping sideways in a half squat with a band above the knees, seen from the front', 'in der halben Kniebeuge mit Band über den Knien seitwärts gehen, von vorn gesehen'],
      st: [['Mini band above the knees, feet hip-width, half squat.', 'Miniband über den Knien, Füße hüftbreit, halbe Kniebeuge.'],
           ['Step sideways with one foot, then follow with the other; the band stays tight.', 'Mit einem Fuß seitwärts treten, dann mit dem anderen nachziehen; das Band bleibt gespannt.'],
           ['Stay low and keep the knees pushed out.', 'Tief bleiben und die Knie nach außen drücken.'],
           ['Walk the reps one way, then come back the other way.', 'Die Wiederholungen in eine Richtung gehen, dann zurück.']],
      mi: [['the knees cave inward', 'push them out against the band', 'die Knie fallen nach innen', 'sie gegen das Band nach außen drücken'],
           ['standing up straight between steps', 'stay in the half squat', 'zwischen den Schritten aufrichten', 'in der halben Kniebeuge bleiben'],
           ['tilting the trunk to swing the leg', 'keep the trunk upright and still', 'den Oberkörper zur Seite kippen, um das Bein zu schwingen', 'den Oberkörper aufrecht und ruhig halten']] },
    pogo: { v: 's', rep: 1600, r: 1,
      k: [[0, 51, 90, 0, 0.5, 6, -1.5, 6, 4, -28, 3, -28, -50, -50],
          [0, 61, 90, 0, 0.5, 16, -1.5, 16, 4, -28, 3, -28, -72, -72]],
      alt: ['small quick hops on the balls of the feet', 'kleine, schnelle Sprünge auf den Fußballen'],
      st: [['Stand tall, feet hip-width, weight on the balls of the feet.', 'Aufrecht stehen, Füße hüftbreit, Gewicht auf den Fußballen.'],
           ['Hop a few centimetres off the floor, mostly from the ankles.', 'Ein paar Zentimeter vom Boden springen, vor allem aus den Fußgelenken.'],
           ['Keep the ankles firm and the knees nearly straight; land softly and bounce straight off.', 'Fußgelenke fest, Knie fast gestreckt; weich landen und gleich wieder abspringen.'],
           ['Stop when the hops get heavy or loud.', 'Aufhören, wenn die Sprünge schwer oder laut werden.']],
      mi: [['landing on the heels', 'stay on the balls of the feet', 'auf den Fersen landen', 'auf den Fußballen bleiben'],
           ['bending the knees deeply', 'keep the spring in the ankles', 'die Knie tief beugen', 'die Federung in den Fußgelenken lassen']] },
    jump_squat: { v: 's', rep: 2200, r: 1,
      k: [[-6, 40, 70, 0, 1.5, 3, -1.5, 3, -8, -29, -9, -29],
          [0, 61, 88, 0, 0.5, 14, -1.5, 14, 16, 25, 15, 25, -65, -65]],
      alt: ['jumping up from a quarter squat and landing softly', 'aus einer Viertelkniebeuge hochspringen und weich landen'],
      st: [['Stand hip-width, swing the arms back and drop into a quarter squat.', 'Hüftbreit stehen, die Arme nach hinten schwingen und in eine Viertelkniebeuge gehen.'],
           ['Jump as high as you can, swinging the arms up.', 'So hoch wie möglich springen und die Arme nach oben schwingen.'],
           ['Land softly on the balls of the feet, knees over the toes.', 'Weich auf den Fußballen landen, Knie über den Zehen.'],
           ['Reset fully before the next jump.', 'Vor dem nächsten Sprung ganz neu ansetzen.']],
      mi: [['the knees cave in on landing', 'land with the knees over the toes', 'die Knie fallen bei der Landung nach innen', 'mit den Knien über den Zehen landen'],
           ['stiff, loud landings', 'land quietly and give into the landing', 'steife, laute Landungen', 'leise landen und in die Landung nachgeben'],
           ['jumping on when tired', 'stop when the height drops', 'müde weiterspringen', 'aufhören, wenn die Höhe nachlässt']] },
    box_jump: { v: 's', rep: 3200, s: [['box', 28, 32, 30]], r: 1,
      k: [[-6, 40, 70, 0, 1.5, 3, -1.5, 3, -14, -26, -15, -26],
          [18, 64, 80, 0, 24, 40, 22.5, 40, 20, 10, 19, 10, -40, -40],
          [38, 64, 70, 0, 46, 33, 44.5, 33, 22, -12, 21, -12]],
      alt: ['jumping onto a box and landing in a half squat', 'auf eine Box springen und in der halben Kniebeuge landen'],
      st: [['Stand about an arm length from a stable box.', 'Etwa eine Armlänge vor einer stabilen Box stehen.'],
           ['Swing the arms back into a quarter squat, then jump onto the box.', 'Die Arme nach hinten schwingen, in eine Viertelkniebeuge gehen und auf die Box springen.'],
           ['Land quietly in a half squat with the whole foot on the box.', 'Leise in der halben Kniebeuge landen, der ganze Fuß auf der Box.'],
           ['Stand up, then step down; do not jump down.', 'Aufrichten, dann heruntersteigen; nicht herunterspringen.']],
      mi: [['a box so high that you land in a deep squat', 'pick a height you land on in a half squat', 'eine so hohe Box, dass du in der tiefen Hocke landest', 'eine Höhe wählen, auf der du in der halben Kniebeuge landest'],
           ['jumping back down', 'step down one foot at a time', 'wieder herunterspringen', 'einen Fuß nach dem anderen heruntersteigen'],
           ['the knees cave in on landing', 'land with the knees over the toes', 'die Knie fallen bei der Landung nach innen', 'mit den Knien über den Zehen landen']] },
    foam_roll: { v: 's', s: [['c', 30, 5, 5, 0], ['c', 30, 5, 1.2, 1]],
      k: [[0, 10, 125, 0, 44, 11, 42.5, 11, -20, 2, -21, 2],
          [-8, 10, 125, 0, 36, 11, 34.5, 11, -20, 2, -21, 2]],
      alt: ['rolling the calves slowly over the foam roller', 'die Waden langsam über die Faszienrolle rollen'],
      st: [['Sit with the roller under the calves, hands behind you on the floor.', 'Hinsetzen, die Rolle unter den Waden, Hände hinter dir am Boden.'],
           ['Lift the hips and roll slowly from below the knee to the ankle.', 'Die Hüfte anheben und langsam von unterhalb des Knies bis zum Knöchel rollen.'],
           ['Pause on tight spots and breathe calmly.', 'An festen Stellen kurz halten und ruhig atmen.'],
           ['Do the thighs and glutes the same way.', 'Oberschenkel und Gesäß genauso rollen.']],
      mi: [['rolling fast back and forth', 'roll slowly, about a hand width per second', 'schnell hin und her rollen', 'langsam rollen, etwa eine Handbreit pro Sekunde'],
           ['rolling over the knee or the back of the knee', 'stay on the muscle', 'über das Knie oder die Kniekehle rollen', 'auf dem Muskel bleiben'],
           ['pressing so hard that you tense up', 'use a pressure you can relax into', 'so stark drücken, dass du dich verspannst', 'einen Druck wählen, bei dem du locker bleibst']] },
    wgs: { v: 's',
      k: [[-10, 24, 15, 0, 22, 3, -52, 8, 18, 2, 17, 2, null, -30],
          [-10, 22, 10, 0, 22, 3, -52, 8, 12, 14, 17, 2, null, -30],
          [-10, 24, 15, 0, 22, 3, -52, 8, 16, 61, 17, 2, null, -30]],
      alt: ['lunge, elbow to the instep, then the arm turns up to the ceiling', 'Ausfallschritt, Ellbogen zum Fußgewölbe, dann dreht der Arm zur Decke'],
      st: [['Step into a long lunge, both hands on the floor inside the front foot.', 'In einen langen Ausfallschritt gehen, beide Hände innen neben dem vorderen Fuß auf dem Boden.'],
           ['Keep the back leg long and lower the inside elbow toward the instep of the front foot.', 'Das hintere Bein lang lassen und den inneren Ellbogen Richtung Fußgewölbe des vorderen Fußes senken.'],
           ['Turn the chest open and reach the same arm to the ceiling; look at the hand.', 'Die Brust aufdrehen und denselben Arm zur Decke strecken; der Hand nachschauen.'],
           ['Put the hand back down, finish the reps and switch sides.', 'Die Hand zurück auf den Boden, die Wiederholungen beenden und die Seite wechseln.']],
      mi: [['the back knee sags to the floor', 'keep the back leg long and active', 'das hintere Knie sinkt auf den Boden', 'das hintere Bein lang und aktiv halten'],
           ['turning only the arm', 'turn the chest with it', 'nur den Arm drehen', 'die Brust mitdrehen']] },
    row_warm: { v: 's', s: [['l', -40, 8, 50, 8], ['c', 58, 16, 9, 0], ['l', 44, 8, 40, 24]], p: [['seat', 'pelvis', 8], ['cable', 54, 16, 'hM', 0, 0], ['bar', 'hM', 0, 0]],
      k: [[8, 13, 70, 0, 38, 14, 36.5, 14, 40, 22, 39, 22, 70, 70],
          [-8, 13, 105, 0, 38, 14, 36.5, 14, -6, 30, -7, 30, 70, 70]],
      alt: ['one stroke on the rowing machine: legs, then body, then arms', 'ein Zug auf dem Rudergerät: Beine, dann Oberkörper, dann Arme'],
      st: [['Strap the feet in; start at the front with the shins upright and the arms straight.', 'Die Füße festschnallen; vorn beginnen, Schienbeine senkrecht, Arme gestreckt.'],
           ['Push with the legs first, then lean back slightly, then pull the handle to the lower ribs.', 'Zuerst mit den Beinen drücken, dann leicht zurücklehnen, dann den Griff zu den unteren Rippen ziehen.'],
           ['Return in reverse order: arms, body, then legs.', 'In umgekehrter Reihenfolge zurück: Arme, Oberkörper, dann Beine.'],
           ['Keep it easy, a steady rhythm until you are lightly sweating.', 'Locker bleiben, gleichmäßiger Rhythmus bis zum leichten Schwitzen.']],
      mi: [['pulling with the arms before the legs have pushed', 'legs, body, arms, in that order', 'mit den Armen ziehen, bevor die Beine gedrückt haben', 'Beine, Oberkörper, Arme, in dieser Reihenfolge'],
           ['rounding the back at the front', 'sit tall and tip forward from the hips', 'vorn den Rücken runden', 'aufrecht sitzen und aus der Hüfte nach vorn kippen'],
           ['rushing the return', 'come forward slowly, about twice as long as the drive', 'hastig nach vorn rollen', 'langsam nach vorn kommen, etwa doppelt so lange wie der Zug']] },
  });
}
const _exdMis = (m, de) => (de ? `Achtung: ${m[2]} → stattdessen ${m[3]}.` : `Watch out: ${m[0]} → instead ${m[1]}.`);
const _exdName = (id, de) => { const e = EXERCISES[id]; return !de ? e.name : e.de ? e.de[0] : _deStr(e.name); };
const _exdEquip = (id, de) => { const e = EXERCISES[id], s = e.eq2 || e.equip; return !de ? s : e.de && !e.eq2 ? e.de[2] : _deStr(s); };
const EXD_VIEW = { f: ['Seen from the front', 'Von vorn gesehen'], t: ['Seen from the front', 'Von vorn gesehen'] };
/**
 * One exercise for the detail sheet (B99): name, focus, equipment, cue, steps, mistakes, the figure and the swaps, in the
 * language of opts.lang ('de' or English). null for an unknown id. opts = { lang, subs, profile, gym }: subs = the swaps of
 * the session row (ids or {id}); without them the swaps come from the strength profile (or bodyweight) for home or the gym.
 * figure = { view, rep (ms per rep, there and back), frames (keyframes: Reduce Motion), path (EXD_STEPS + 1 samples per
 * keyframe segment), scene (static primitives), box [x0, y0, x1, y1] (y up, floor y = 0) }; a frame = { j: 17 joints as
 * x, y pairs in EXD_J order, c: spine curve, g: moving primitives }.
 */
function _exercise(id, opts) {
  const o = opts || {}, de = o.lang === 'de', e = EXERCISES[id], X = e && _exdLib()[id];
  if (!X) return null;
  const tr = s => (de ? _deStr(s) : s), L = de ? 1 : 0;
  const subs = Array.isArray(o.subs) ? o.subs.map(s => (s && typeof s === 'object' ? s.id : s)).filter(s => typeof s === 'string' && EXERCISES[s] && s !== id)
    : e.pat && e.pat !== 'warm' ? _spSubs(id, _spCtx(_spClean(o.profile || {}), !!o.gym), new Set()).map(s => s.id) : [];
  const name = _exdName(id, de);
  return { id, name, focus: de && e.de ? e.de[1] : tr(e.focus), equip: _exdEquip(id, de), cue: de && e.de ? e.de[3] : tr(e.cue),
           steps: X.st.map(s => s[L]), mistakes: X.mi.map(m => _exdMis(m, de)), alt: `Animation: ${name}, ${X.alt[L]}`,
           viewLabel: EXD_VIEW[X.v] ? EXD_VIEW[X.v][L] : null, figure: _exdFigure(X),
           swaps: subs.map(s => ({ id: s, name: _exdName(s, de), equip: _exdEquip(s, de) })) };
}
// ── Matching indoor workouts (Zwift, MyWhoosh) ───────────────────────────────
// c.workouts: your own library, measured from your rides (workouts_lib.py). WORKOUT_CATALOG: classics from
// the platforms' libraries you haven't ridden yet, with structures from their published descriptions.
const WORKOUT_CATALOG = [
  { name: '2×20 FTP Intervals', platform: 'Zwift', code: 'THR', mins: 80, work: 40, note: '2 × 20 min at FTP',
    url: 'https://whatsonzwift.com/workouts/60-90-minutes-to-burn/2x20-ftp-intervals' },
  { name: '2×15 FTP Intervals', platform: 'Zwift', code: 'THR', mins: null, work: 30, note: '2 × 15 min at FTP, 10 min Z2 between',
    url: 'https://whatsonzwift.com/workouts/30-60-minutes-to-burn/2x15-ftp-intervals' },
  { name: 'Threshold 20', platform: 'MyWhoosh', code: 'THR', mins: 61, work: 40, note: '2 × 20 min at 95% FTP' },
  { name: 'Active Recovery', platform: 'Zwift', code: 'REC', mins: 45, work: 0, note: '45 min at 50% FTP, nothing harder',
    url: 'https://whatsonzwift.com/workouts/active-offseason/week-10-day-5-active-recovery' },
  { name: 'FTP Builder: Active Recovery', platform: 'Zwift', code: 'REC', mins: 44, work: 0, note: 'Z1 with short 73% cadence spins',
    url: 'https://whatsonzwift.com/workouts/ftp-builder/week-2-day-5-active-recovery' },
];
// A recovery match must be easy by design, not just ridden easy once: no tempo or harder, mostly Z1.
const _isEasy = w => {
  if (w.src === 'library') return true;
  const z = w.zones || {}, tot = Object.values(z).reduce((a, b) => a + (+b || 0), 0) || 1;
  const hard = Object.entries(z).filter(([k]) => !['rec', 'end'].includes(k)).reduce((a, [, v]) => a + (+v || 0), 0);
  return hard === 0 && (z.end || 0) / tot <= 0.3 && (w.IF || 0) <= 0.6 &&
         !/\b(vo2|ftp|threshold|sprint|anaerobic|over|hiit|ramp|\d+\s*by\s*\d+|\d+x\d+)/i.test(w.name);
};
const _WLABEL = { VO2: 'above 106% FTP', THR: 'around FTP', SST: 'at 88–94% FTP', AN: 'well above FTP', OPEN: 'in short surges' };
function _matches(c, s, cap) {
  if (!s || !s.dur || s.test || ['REST', 'LONG'].includes(s.base)) return [];
  const fam = { VO2: ['VO2'], AN: ['AN', 'VO2'], THR: ['THR', 'SST'], SST: ['SST', 'THR'], OPEN: ['OPEN', 'END'], END: ['END', 'OPEN'], REC: ['REC'] }[s.base];
  if (!fam) return [];
  const W = s.struct ? s.struct.reps * s.struct.on : s.base === 'OPEN' ? 3 : 0;
  const pool = [...(c.workouts || []).map(w => ({ ...w, src: 'history' })), ...WORKOUT_CATALOG.map(w => ({ ...w, src: 'library' }))];
  const scored = pool.filter(w => fam.includes(w.code) && (cap == null || w.mins == null || w.mins <= cap) &&
                                  (s.base !== 'REC' || _isEasy(w))).map(w => {
    let sc = w.mins != null ? Math.abs(w.mins - s.dur) / s.dur : 0.3;
    if (W) sc += Math.abs((w.work || 0) - W) / W;
    if (w.code !== s.base) sc += 0.35;
    if (w.src === 'library') sc += 0.15;
    else sc -= Math.min(0.2, (w.count || 1) * 0.02);
    return { w, sc };
  }).filter(x => x.sc < 0.9 && (s.key || x.w.mins == null || Math.abs(x.w.mins - s.dur) / s.dur <= 0.35))
    .sort((a, b) => a.sc - b.sc);
  const yr = c.generated ? c.generated.slice(0, 4) : null;
  const when = d => _fmtDay(d, 'dm') + (d.slice(0, 4) !== yr ? ` ${d.slice(0, 4)}` : '');
  const out = [], seen = new Set();
  for (const { w } of scored) {
    if (seen.has(w.platform + w.name) || out.length >= 3) continue;
    seen.add(w.platform + w.name);
    const meta = [w.platform, w.mins != null ? `${w.mins} min` : null,
                  w.note || (w.work ? `${Math.round(w.work)} min ${_WLABEL[w.code] || ''}`.trim() : null),
                  w.src === 'history' ? `ridden ${w.count}×, last ${when(w.last)}` : 'from the library'].filter(Boolean).join(' · ');
    out.push({ name: w.name, platform: w.platform, mins: w.mins, src: w.src, meta, activity: w.src === 'history' ? w.id : null,
               url: w.url || null });
  }
  return out;
}

function _feedback(c) {
  const F = (c.feedback || []).filter(f => f && f.type)
    .sort((a, b) => String(a.created || a.date || '').localeCompare(String(b.created || b.date || '')));
  const avail = {}, feel = {}, rpe = {}, eps = [];
  let pattern = null, coreTarget = 2, strength = null;
  for (const f of F) {
    if (f.type === 'avail') { if (f.minutes == null) delete avail[f.date]; else avail[f.date] = Math.max(0, +f.minutes); }
    else if (f.type === 'feel') { if (f.value == null) delete feel[f.date]; else feel[f.date] = f; }
    else if (f.type === 'rpe') { if (f.value == null) delete rpe[f.activity]; else rpe[f.activity] = +f.value; }
    else if (f.type === 'pattern') pattern = f.days || null;
    else if (f.type === 'core') coreTarget = f.value == null ? 2 : Math.max(0, Math.min(4, +f.value));
    else if (f.type === 'strength') strength = f.value === null ? null : _spClean(f.strength) || strength;   // B93: newest wins as a whole
    else if (f.type === 'sick') {
      const open = eps.find(e => !e.end);
      if (open) { if (f.value === 'body') open.sev = 'body'; }
      else eps.push({ start: f.date, end: null, sev: f.value === 'body' ? 'body' : 'neck' });
    } else if (f.type === 'well') {
      const open = eps.find(e => !e.end);
      if (open) open.end = f.date > open.start ? f.date : _addDays(open.start, 1);
    }
  }
  const span = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  // Season projection (B59): an episode nobody closed is assumed over on c._wellBy (next Monday), not after 2 weeks
  if (c._wellBy) for (const e of eps) if (!e.end) e.end = e.start < c._wellBy ? (_addDays(e.start, 14) < c._wellBy ? _addDays(e.start, 14) : c._wellBy) : _addDays(e.start, 1);
  // ill days → 'neck' | 'body'; the days after → 'return' (easy only, as many days as you were ill, 2–5)
  const illness = d => {
    let st = null;
    for (const e of eps) {
      const end = e.end || _addDays(e.start, 14);               // an episode nobody closed ends after 2 weeks
      if (d >= e.start && d < end) return e.sev;
      if (d >= end && d < _addDays(end, Math.min(5, Math.max(2, span(e.start, end))))) st = 'return';
    }
    return st;
  };
  const cap = d => {
    if (Object.prototype.hasOwnProperty.call(avail, d)) return avail[d];
    if (pattern) {
      const wd = String((new Date(d + 'T12:00:00').getDay() + 6) % 7 + 1);
      if (pattern[wd] != null) return Math.max(0, +pattern[wd]);
    }
    return null;
  };
  const open = eps.find(e => !e.end) || null;
  const P = _planInputs(F);
  const cap0 = cap;
  const capP = d => (P.blocked(d) || P.skips.has(d)) ? 0 : cap0(d);
  return { cap: capP, illness, feel, rpe, coreTarget, pattern, open, strength, ...P };
}
// Season plan inputs (B59), validated: invalid entries are ignored (the Worker and the Mac inbox drop them already).
const BLOCK_REASONS = ['holiday', 'travel', 'illness', 'other'];
const BLOCK_LABEL = { holiday: 'Holiday', travel: 'Travel', illness: 'Ill', other: 'Blocked' };
const BLOCK_WHY = { holiday: 'holiday', travel: 'travelling', illness: 'unwell', other: 'blocked' };
const PLAN_TYPES = ['block', 'week_easy', 'long_day', 'hours_week', 'move', 'skip'];
const _isoOk = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T12:00:00Z'));
function _planInputs(F) {
  const by = {};
  for (const f of F) {
    if (!PLAN_TYPES.includes(f.type) || f.id == null) continue;
    if (f.value === null) { delete by[f.id]; continue; }
    by[f.id] = f;
  }
  const blocks = [], easy = new Set(), hours = {}, moves = [], skips = new Set();
  let longDay = null, hoursDefault = null, longSet = false, hoursSet = false;
  for (const f of Object.values(by).sort((a, b) => String(a.created || '').localeCompare(String(b.created || '')))) {
    if (f.type === 'block') {
      if (!_isoOk(f.from) || !_isoOk(f.to) || f.to < f.from || _span(f.from, f.to) > 59) continue;
      blocks.push({ id: String(f.id), from: f.from, to: f.to, days: _span(f.from, f.to) + 1,
                    reason: BLOCK_REASONS.includes(f.reason) ? f.reason : 'other' });
    } else if (f.type === 'week_easy') { if (_isoOk(f.monday)) easy.add(_mondayOf(f.monday)); }
    else if (f.type === 'long_day') {                 // newest wins; null = automatic
      const w = f.weekday == null ? null : +f.weekday;
      if (w === null || (Number.isInteger(w) && w >= 1 && w <= 7)) { longDay = w; longSet = true; }
    } else if (f.type === 'hours_week') {
      const h = f.hours == null ? null : +f.hours;
      if (h !== null && !(isFinite(h) && h >= 0 && h <= 40)) continue;
      if (f.monday == null) { hoursDefault = h; hoursSet = true; }
      else if (_isoOk(f.monday)) { if (h === null) delete hours[_mondayOf(f.monday)]; else hours[_mondayOf(f.monday)] = h; }
    } else if (f.type === 'move') { if (_isoOk(f.from) && _isoOk(f.to) && f.from !== f.to) moves.push({ id: String(f.id), from: f.from, to: f.to }); }
    else if (f.type === 'skip') { if (_isoOk(f.date)) skips.add(f.date); }
  }
  // a newer move of the same day replaces an older one
  const mv = {}; for (const m of moves) mv[m.from] = m;
  const blocked = d => blocks.find(b => d >= b.from && d <= b.to) || null;
  const hoursWeek = mon => Object.prototype.hasOwnProperty.call(hours, mon) ? hours[mon] : hoursDefault;
  return { blocks, blocked, easyWeeks: easy, longDay: longSet ? longDay : null, hoursWeek, hoursDefault: hoursSet ? hoursDefault : null, hoursByWeek: hours,
           moves: Object.values(mv), skips };
}
function _coachSeries(c, today) {
  const s = c.series.map(x => ({ ...x }));
  const kC = 1 - Math.exp(-1 / 42), kA = 1 - Math.exp(-1 / 7);
  let last = s[s.length - 1];
  while (last.date < today) {           // page viewed after the export: let load decay
    last = { date: _addDays(last.date, 1), tss: 0, train: 0, ctl: last.ctl * (1 - kC), atl: last.atl * (1 - kA) };
    s.push(last);
  }
  return { s, byDate: Object.fromEntries(s.map(x => [x.date, x])), today };
}

// ── Power or heart-rate mode ──────────────────────────────────────────────────
// Power mode needs an FTP and at least one ride with real power in the last ~60 days
// (c.power_rides_60d from the export; older exports: a power-based activity in the window).
// Otherwise, or when forced with c.hrOnly, key sessions are prescribed by heart rate relative
// to threshold HR (c.lthr, see load_model.py) and by feel (RPE): HR lags behind the effort,
// so VO2max reps go by feel with HR as a check. Zones (% of LTHR): Z1 < 81, Z2 81–89,
// Z3 89–95 (tempo / sweet spot), Z4 95–100 (threshold), Z5 > 100.
// Power mode prescribes watts; its HR targets use the same LTHR zones (heart rate as a check).
function _mode(c) {
  const pref = c._pref || (c.hrOnly ? 'hr' : 'auto');
  if (pref === 'hr' || !c.ftp) return 'hr';
  if (pref === 'power') return 'power';
  if (c.power_rides_60d != null) return c.power_rides_60d > 0 ? 'power' : 'hr';
  return (c.activities || []).some(a => a.method === 'power') ? 'power' : 'hr';
}
// Athlete settings (app → feedback entries, newest wins; the export applies the same entries to
// config, see load_model.feedback_settings). Precedence: newest 'lthr' / 'hrmode' entry in
// c.feedback (includes the phone's unsent entries) > top-level c.lthrOverride / c.modePref
// (optional, for callers that inject them directly) > the export (c.lthr, c.lthr_method, c.hrOnly).
// "Automatic" (value null) falls back to c.lthr_auto, the calibrated value without any override.
const LTHR_MIN = 120, LTHR_MAX = 210, MODE_PREFS = ['auto', 'hr', 'power'], TERMS_PREFS = ['expert', 'plain'];
const STYLE_PREFS = ['balanced', 'polarised', 'sweetspot'], CRUNCH_PREFS = ['on', 'off'], RHYTHM_PREFS = ['auto', '2+1', '3+1'];   // B80, B81
const SPORT_PREFS = ['cycling', 'running', 'both'];                                    // B85: sport mode
const VENUE_PREFS = ['auto', 'indoor', 'outdoor'];                                      // B82: per weekday
const _cleanVenue = m => { const o = {}; if (m && typeof m === 'object') for (let d = 1; d <= 7; d++) if (VENUE_PREFS.includes(m[d]) && m[d] !== 'auto') o[d] = m[d]; return o; };
const _okRunPace = v => v != null && v !== '' && isFinite(+v) && +v >= 150 && +v <= 600;   // B85: s/km
const _okLthr = v => v != null && v !== '' && isFinite(+v) && +v >= LTHR_MIN && +v <= LTHR_MAX;
function _prefs(c) {
  let lt = null, hm = null, tm = null, fc = null, md = null, sy = null, cr = null, rh = null, sp = null, rp = null, vn = null;
  (c.feedback || []).filter(f => f && ['lthr', 'hrmode', 'terms', 'focus', 'modules', 'style', 'crunch', 'rhythm', 'sport', 'runpace', 'venue'].includes(f.type))
    .sort((a, b) => String(a.created || '').localeCompare(String(b.created || '')))
    .forEach(f => {
      if (f.type === 'lthr' && (f.value == null || _okLthr(f.value))) lt = f;       // out-of-range entries are ignored
      if (f.type === 'hrmode' && MODE_PREFS.includes(f.value)) hm = f;
      if (f.type === 'terms' && TERMS_PREFS.includes(f.value)) tm = f;
      if (f.type === 'focus' && FOCUS_PREFS.includes(f.value)) fc = f;                  // B62
      if (f.type === 'modules' && (f.value === null || (f.modules && typeof f.modules === 'object'))) md = f;
      if (f.type === 'style' && STYLE_PREFS.includes(f.value)) sy = f;                 // B80
      if (f.type === 'crunch' && CRUNCH_PREFS.includes(f.value)) cr = f;
      if (f.type === 'rhythm' && RHYTHM_PREFS.includes(f.value)) rh = f;               // B81
      if (f.type === 'sport' && SPORT_PREFS.includes(f.value)) sp = f;                 // B85
      if (f.type === 'runpace' && (f.value == null || _okRunPace(f.value))) rp = f;
      if (f.type === 'venue' && f.venue && typeof f.venue === 'object') vn = f;            // B82
    });
  const auto = c.lthr_auto != null ? { v: c.lthr_auto, m: c.lthr_auto_method || null }
             : c.lthr_method !== 'override' && c.lthr ? { v: c.lthr, m: c.lthr_method || null }
             : { v: null, m: 'default' };
  let L, m;
  if (lt) [L, m] = lt.value == null ? [auto.v, auto.m] : [Math.round(+lt.value), 'override'];
  else if (_okLthr(c.lthrOverride)) [L, m] = [Math.round(+c.lthrOverride), 'override'];
  else if (c.lthrOverride === null && 'lthrOverride' in c) [L, m] = [auto.v, auto.m];
  else [L, m] = [c.lthr || null, c.lthr_method || null];
  const dflt = Math.round((c.max_hr || 190) * 0.89);
  if (!L) [L, m] = [dflt, 'default'];
  if (!auto.v) [auto.v, auto.m] = [dflt, 'default'];
  const pref = hm ? hm.value : MODE_PREFS.includes(c.modePref) ? c.modePref : c.hrOnly ? 'hr' : 'auto';
  const focus = fc ? fc.value : FOCUS_PREFS.includes(c.focusPref) ? c.focusPref : 'performance';
  // terms: the athlete's own choice wins; without one, the focus sets the default (plain for fitness and health)
  const terms = tm ? tm.value : TERMS_PREFS.includes(c.termsPref) ? c.termsPref : focus === 'performance' ? 'expert' : 'plain';
  const modules = md && md.value !== null ? _cleanModules(md.modules) : {};
  const style = sy ? sy.value : STYLE_PREFS.includes(c.stylePref) ? c.stylePref : 'balanced';
  const crunch = cr ? cr.value === 'on' : c.crunchPref === true;
  const rhythm = rh ? rh.value : RHYTHM_PREFS.includes(c.rhythmPref) ? c.rhythmPref : 'auto';
  const sport = sp ? sp.value : SPORT_PREFS.includes(c.sportPref) ? c.sportPref : 'cycling';
  const runPace = rp ? (rp.value == null ? null : Math.round(+rp.value)) : _okRunPace(c.runPaceOverride) ? Math.round(+c.runPaceOverride) : null;
  const venue = _cleanVenue(vn ? vn.venue : c.venuePref);       // B82: only the days set to indoor / outdoor; the rest is auto
  return { L, m, pref, terms, focus, modules, autoL: auto.v, autoM: auto.m, style, crunch, rhythm, sport, runPace, venue };
}
function _lthr(c) { return c._L || c.lthr || Math.round((c.max_hr || 190) * 0.89); }
// Heart-rate intensity factor, the same scale as hrTSS in load_model.py: IF_hr = (HR − rest) / (LTHR − rest)
function _ifh(c, hr) { const r = c.rest_hr || 50, L = _lthr(c); return Math.max(0, (hr - r) / Math.max(1, L - r)); }
const _LTHR_SRC = { 'power-calibrated': 'calibrated from your power data', 'hr-estimate': 'estimated from heart rate',
                    override: 'set manually', default: '89% of max HR' };

// ── Plain-language terms (B65) ────────────────────────────────────────────────
// terms = 'plain' (setting, see _prefs): the model's user-facing strings are rewritten by ONE pass over the
// finished model (_plainify), so no sentence is duplicated. Numbers stay; only the jargon changes:
//   TSS → training load / load points · CTL → fitness · ATL → fatigue · TSB → freshness
//   ACWR → load ramp · IF → intensity · NP → weighted power · VI → variability
// FTP stays and is explained once, in model.sub. Order matters: the long phrases come first.
// Keep in sync with the glossary in docs/METHODOLOGY.md and the label helper in the apps (T() / Terms.swift).
const _PLAIN_RULES = [
  [/\b(f|F)itness \(CTL\)/g, '$1itness'], [/\b(f|F)orm \(TSB\)/g, (m, f) => f === 'F' ? 'Freshness' : 'freshness'],
  [/\b(f|F)atigue \(ATL\)/g, '$1atigue'], [/\bintensity factor\b/g, 'intensity'],
  [/\bIF (\d)/g, 'intensity $1'], [/\bIF about /g, 'intensity about '], [/\bIF\b/g, 'intensity'],
  [/(\d) TSS\b/g, '$1 load points'], [/\bTSS (\d)/g, 'load $1'], [/\bTSS\b/g, 'training load'],
  [/\bCTL\b/g, 'fitness'], [/\bATL\b/g, 'fatigue'], [/\bTSB\b/g, 'freshness'], [/\bACWR\b/g, 'load ramp'],
  [/\bNP (\d)/g, 'weighted power $1'], [/\bVI (\d)/g, 'variability $1'],
  [/^Form$/, 'Freshness'], [/^Load ratio$/, 'Load ramp'], [/\bform is deep\b/g, 'freshness is very low'],
];
const _FTP_NOTE = 'the power you can hold for about an hour';
function _plainStr(s) { return _PLAIN_RULES.reduce((t, [re, to]) => t.replace(re, to), s); }
function _plainify(v) {
  if (typeof v === 'string') return _plainStr(v);
  if (Array.isArray(v)) return v.map(x => _plainify(x));
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = _plainify(v[k]); return o; }
  return v;
}
function _plainModel(M) {
  const o = _plainify(M);
  if (typeof o.sub === 'string') o.sub = o.sub.replace(/\bFTP (\d+) W/, `FTP, ${_FTP_NOTE}, $1 W`);
  return o;
}
function _plainFor(c, out) { return c._terms === 'plain' ? _plainify(out) : out; }

// ── German (B26) ──────────────────────────────────────────────────────────────
// lang = 'de' (option of model / seasonWeek / raceDay / power, or c.lang): ONE rewrite pass over the finished output,
// like the plain-terms layer, so no sentence is written twice. Strings are tokenised (numbers, weekday and month
// names, event names, weekday lists), looked up as sentences in _DE_T (English template → German template), and
// the tokens are filled back localised: "Sat 23 Jan" → "Sa 23. Jan", 1.5 → 1,5, 6,500 → 6.500. Unknown sentences
// are split at "; ", " · ", ": " and ", " and the pieces are looked up again; what is still unknown stays English
// (tests/test_coach_de.mjs fails on it). Token marks in the table: # number, § weekday, ¶ full weekday,
// µ month, ¦ weekday list, ¤ event name, ‡ race priority A/B/C; {#2} = the second number of the sentence (to reorder).
// Identifier fields (codes, keys, dates, ids) are skipped, see _DE_SKIP. terms = plain works on the German text
// (_PLAIN_DE). Add new engine copy to _DE_T in the same change; METHODOLOGY.md stays English.
const _DE_DN = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const _DE_DNL = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const _DE_MN = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const _DE_MNL = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const _DE_MK = { '#': '\uE000', '§': '\uE001', '¶': '\uE002', 'µ': '\uE003', '¦': '\uE004', '¤': '\uE005', '‡': '\uE006' };
const _DE_MARKS = '\uE000\uE001\uE002\uE003\uE004\uE005\uE006';
const _DE_SKIP = new Set(['id', 'key', 'kind', 'code', 'base', 'type', 'date', 'monday', 'from', 'to', 'sport', 'phase', 'level', 'effect', 'state',
  'keys', 'ref', 'fmt', 'status', 'mode', 'terms', 'style', 'rhythm', 'url', 'icon', 'sym', 'tag', 'tags', 'route', 'src', 'source', 'weekType', 'phases',
  'sheet', 'confidence', 'ftpSource', 'ftpConfidence', 'method', 'chart', 'basis', 'eventRole', 'grade', 'platform', 'sportKey', 'unit', 'dir', 'trend', 'band', 'role', 'cat',
  'paceMethod', 'lthrMethod', 'paceConfidence', 'raceDistance', 'dist', 'family',   // B85
  'pattern', 'place', 'block', 'group']);   // B93
const _DE_SKIPTREE = new Set(['stored']);   // B93: the stored strength profile (keys and ids) stays as it is
// The German table is built on first use (German output or the DE tests), not at load: building it costs ~100 ms of CPU,
// which together with the session variants broke the Worker's startup limit (engine 36).
let _DE_TABLE = null;
const _deT = () => _DE_TABLE || (_DE_TABLE = _deBuild());
function _deBuild() {
const _DE_RAW = {};
// <<DE_TABLE
Object.assign(_DE_RAW, {
  "# /min": "# /min",
  "# TSS": "# TSS",
  "# bottle (# g), gels start in hour #": "# Flasche (# g), Gels ab Stunde #",
  "# bottle + # gel (about # g), first sips within # min": "# Flasche + # Gel (ca. # g), erste Schlucke innerhalb von # min",
  "# bottle + # gels (about # g)": "# Flasche + # Gels (ca. # g)",
  "# bottle + # gels (about # g), first sips within # min": "# Flasche + # Gels (ca. # g), erste Schlucke innerhalb von # min",
  "# bottle of sports drink (# ml, about # g) per hour": "# Flasche Sportgetränk (# ml, ca. # g) pro Stunde",
  "# bottle of sports drink (# ml, about # g) per hour + # gel (about # g each)": "# Flasche Sportgetränk (# ml, ca. # g) pro Stunde + # Gel (je ca. # g)",
  "# bottle of sports drink (# ml, about # g) per hour + # gel (about # g each), plus water to about # ml": "# Flasche Sportgetränk (# ml, ca. # g) pro Stunde + # Gel (je ca. # g), dazu Wasser bis etwa # ml",
  "# bottle of sports drink (# ml, about # g) per hour + # gels (about # g each)": "# Flasche Sportgetränk (# ml, ca. # g) pro Stunde + # Gels (je ca. # g)",
  "# bottle of sports drink (# ml, about # g) per hour + # gels (about # g each), plus water to about # ml": "# Flasche Sportgetränk (# ml, ca. # g) pro Stunde + # Gels (je ca. # g), dazu Wasser bis etwa # ml",
  "# bottle of sports drink (# ml, about # g) per hour, plus water to about # ml": "# Flasche Sportgetränk (# ml, ca. # g) pro Stunde, dazu Wasser bis etwa # ml",
  "# bpm": "# bpm",
  "# bpm higher above resting than usual": "# bpm höher über dem Ruhepuls als sonst",
  "# core": "# Core",
  "# core sessions don't fit this week with # h between them": "# Core-Einheiten passen diese Woche nicht mit # h Abstand dazwischen",
  "# core sessions fewer this week: no core around the race": "# Core-Einheiten weniger diese Woche: kein Core rund ums Rennen",
  "# d vs # d": "# d gegenüber # d",
  "# day to ¤ (§ # µ)": "# Tag bis ¤ (§ # µ)",
  "# days ago": "vor # Tagen",
  "# days before: #–# g carbs per kg body weight, low in fibre": "# Tage vorher: #–# g Kohlenhydrate pro kg Körpergewicht, ballaststoffarm",
  "# days blocked this week (holiday): the target is scaled to the # days left, nothing is made up later": "# Tage diese Woche gesperrt (Urlaub): Das Ziel wird auf die # verbleibenden Tage angepasst, nichts wird nachgeholt",
  "# days blocked this week (travel): the target is scaled to the # days left, nothing is made up later": "# Tage diese Woche gesperrt (Reise): Das Ziel wird auf die # verbleibenden Tage angepasst, nichts wird nachgeholt",
  "# days blocked: the target is scaled to the days left": "# Tage gesperrt: Das Ziel wird auf die verbleibenden Tage angepasst",
  "# days to go · ¤": "noch # Tage · ¤",
  "# days to ¤ (§ # µ)": "# Tage bis ¤ (§ # µ)",
  "# h # + # × # min tempo": "# h # + # × # min Tempo",
  "# h # indoors, steady Z# (about # TSS)": "# h # drinnen, gleichmäßig Z# (ca. # TSS)",
  "# h # · # km · # km/h": "# h # · # km · # km/h",
  "# h # · # km · # m · # km/h": "# h # · # km · # m · # km/h",
  "# h # · key session": "# h # · Schlüsseleinheit",
  "# h awake since #:#": "# h wach seit #:#",
  "# h of your # h need": "# h von deinem Bedarf von # h",
  "# h of your # h need (more after yesterday's training)": "# h von deinem Bedarf von # h (nach dem gestrigen Training mehr)",
  "# h short of your need over the last # nights": "# h unter deinem Bedarf in den letzten # Nächten",
  "# h · key session": "# h · Schlüsseleinheit",
  "# hard effort in # weeks": "# harte Belastung in # Wochen",
  "# hard efforts in # weeks": "# harte Belastungen in # Wochen",
  "# hard sessions is too many to absorb": "# harte Einheiten sind zu viel zum Verarbeiten",
  "# key": "# Schlüssel",
  "# key sessions": "# Schlüsseleinheiten",
  "# key sessions were not done as planned": "# Schlüsseleinheiten wurden nicht wie geplant gefahren",
  "# min": "# min",
  "# min (planned #) · easy as planned": "# min (geplant #) · locker wie geplant",
  "# min (planned #) · too easy for threshold": "# min (geplant #) · zu locker für Schwelle",
  "# min (planned #), but the ride was too easy for threshold intervals average heart rate # bpm": "# min (geplant #), aber die Fahrt war zu locker für Schwellenintervalle, Herzfrequenz im Schnitt # bpm",
  "# min (planned #), easy as planned (#% above # W)": "# min (geplant #), locker wie geplant (#% über # W)",
  "# min (planned #), hard · no power for interval check": "# min (geplant #), hart · keine Leistung für die Intervallprüfung",
  "# min (planned #), ridden as hard work, average heart rate # bpm": "# min (geplant #), als harte Arbeit gefahren, Herzfrequenz im Schnitt # bpm",
  "# min Z# with # × # min at #–# W, # min easy between": "# min Z# mit # × # min bei #–# W, dazwischen # min locker",
  "# min Z# with # × # min hard (RPE #), # min easy between": "# min Z# mit # × # min hart (RPE #), dazwischen # min locker",
  "# min awake": "# min wach",
  "# min awake, # wake-ups": "# min wach, # Mal aufgewacht",
  "# min awake, # wake-up": "# min wach, # Mal aufgewacht",
  "# min awake, # wake-up: a quiet night": "# min wach, # Mal aufgewacht: eine ruhige Nacht",
  "# min awake, # wake-up: a restless night": "# min wach, # Mal aufgewacht: eine unruhige Nacht",
  "# wake-up": "# Mal aufgewacht",
  "# wake-ups": "# Mal aufgewacht",
  "# min awake, # wake-ups: a quiet night": "# min wach, # Mal aufgewacht: eine ruhige Nacht",
  "# min awake, # wake-ups: a restless night": "# min wach, # Mal aufgewacht: eine unruhige Nacht",
  "# min awake: a quiet night": "# min wach: eine ruhige Nacht",
  "# min awake: a restless night": "# min wach: eine unruhige Nacht",
  "# min cool-down": "# min Ausfahren",
  "# min easy warm-up with # × # min fast pedalling, # min easy, then # min as hard as you can hold evenly: start steady, empty the tank in the last # min": "# min locker einfahren mit # × # min schnellem Treten, # min locker, dann # min so hart, wie du es gleichmäßig halten kannst: ruhig beginnen, in den letzten # min alles geben",
  "# min in Z#+: a real VO#max stimulus": "# min in Z#+: ein echter VO#max-Reiz",
  "# min in Z#–Z# (# min at threshold) at IF #: solid quality session": "# min in Z#–Z# (# min an der Schwelle) bei IF #: solide Qualitätseinheit",
  "# min warm-up, # sets of # × (# s at #–# W, # s easy) with # min easy between sets, # min cool-down": "# min Einfahren, # Serien à # × (# s bei #–# W, # s locker), zwischen den Serien # min locker, # min Ausfahren",
  "# min warm-up, # sets of # × (# s hard (RPE #–#, the hardest effort you can repeat for every rep), # s easy) with # min easy between sets, # min cool-down": "# min Einfahren, # Serien à # × (# s hart (RPE #–#, die härteste Belastung, die du bei jeder Wiederholung halten kannst), # s locker), zwischen den Serien # min locker, # min Ausfahren",
  "# min warm-up, # × # min at #–# W at #–# rpm, seated, with # min easy, # min cool-down": "# min Einfahren, # × # min bei #–# W mit #–# U/min, sitzend, dazwischen # min locker, # min Ausfahren",
  "# min warm-up, # × # min at #–# W with # min easy, # min cool-down": "# min Einfahren, # × # min bei #–# W, dazwischen # min locker, # min Ausfahren",
  "# min warm-up, # × # min at #–# W with a # s sprint at #–# W every # min, # min easy between, # min cool-down": "# min Einfahren, # × # min bei #–# W mit einem #-s-Sprint bei #–# W alle # min, dazwischen # min locker, # min Ausfahren",
  "# min warm-up, # × # min at #–# bpm (RPE #, comfortably hard) with # min easy, # min cool-down": "# min Einfahren, # × # min bei #–# bpm (RPE #, angenehm hart), dazwischen # min locker, # min Ausfahren",
  "# min warm-up, # × # min hard (RPE #–#, the hardest effort you can repeat for every rep) with # min easy, # min cool-down": "# min Einfahren, # × # min hart (RPE #–#, die härteste Belastung, die du bei jeder Wiederholung halten kannst), dazwischen # min locker, # min Ausfahren",
  "# min warm-up, # × # min over-unders (# × # min at #–# W, # min at #–# W) with # min easy, # min cool-down": "# min Einfahren, # × # min Over-Unders (# × # min bei #–# W, # min bei #–# W), dazwischen # min locker, # min Ausfahren",
  "# min warm-up, # × # min over-unders (# × # min at #–# bpm (RPE #, comfortably hard), # min a little harder (RPE #)) with # min easy, # min cool-down": "# min Einfahren, # × # min Over-Unders (# × # min bei #–# bpm (RPE #, angenehm hart), # min etwas härter (RPE #)), dazwischen # min locker, # min Ausfahren",
  "# min warm-up, # × # s at #–# W with # min easy, # min cool-down": "# min Einfahren, # × # s bei #–# W, dazwischen # min locker, # min Ausfahren",
  "# min · # km · # km/h": "# min · # km · # km/h",
  "# min · # km · # m · # km/h": "# min · # km · # m · # km/h",
  "# min · key session": "# min · Schlüsseleinheit",
  "# months ago": "vor # Monaten",
  "# ms": "# ms",
  "# of # TSS": "# von # TSS",
  "# of # intervals at #% of target": "# von # Intervallen bei #% des Ziels",
  "# of # intervals, # at #% of target; the last faded to #%": "# von # Intervallen, # bei #% des Ziels; das letzte fiel auf #% ab",
  "# of # intervals, # at #% of target; the last was cut short after # of # min": "# von # Intervallen, # bei #% des Ziels; das letzte wurde nach # von # min abgebrochen",
  "# of # intervals, last one cut short": "# von # Intervallen, das letzte abgebrochen",
  "# of # intervals, last one faded": "# von # Intervallen, das letzte ließ nach",
  "# of # min": "# von # min",
  "# of # min in the target range": "# von # min im Zielbereich",
  "# of # min planned (#% above # W)": "# von # min geplant (#% über # W)",
  "# of # min planned (IF #)": "# von # min geplant (IF #)",
  "# of # min · easy as planned": "# von # min · locker wie geplant",
  "# of # min · too easy for VO#max": "# von # min · zu locker für VO#max",
  "# of # min · too easy for gravel": "# von # min · zu locker für Gravel",
  "# of # min · too easy for sweet spot": "# von # min · zu locker für Sweet Spot",
  "# of # min · too easy for threshold": "# von # min · zu locker für Schwelle",
  "# of # min, but the ride was too easy for VO#max intervals (IF #)": "# von # min, aber die Fahrt war zu locker für VO#max-Intervalle (IF #)",
  "# of # min, but the ride was too easy for VO#max intervals (short) (IF #)": "# von # min, aber die Fahrt war zu locker für VO#max-Intervalle (kurz) (IF #)",
  "# of # min, but the ride was too easy for gravel surges #/# (IF #)": "# von # min, aber die Fahrt war zu locker für Gravel-Antritte #/# (IF #)",
  "# of # min, but the ride was too easy for sweet spot (IF #)": "# von # min, aber die Fahrt war zu locker für Sweet Spot (IF #)",
  "# of # min, but the ride was too easy for sweet spot (short) (IF #)": "# von # min, aber die Fahrt war zu locker für Sweet Spot (kurz) (IF #)",
  "# of # min, but the ride was too easy for threshold intervals (IF #)": "# von # min, aber die Fahrt war zu locker für Schwellenintervalle (IF #)",
  "# of # min, but the ride was too easy for threshold intervals (short) (IF #)": "# von # min, aber die Fahrt war zu locker für Schwellenintervalle (kurz) (IF #)",
  "# of # min, but the ride was too easy for threshold intervals average heart rate # bpm": "# von # min, aber die Fahrt war zu locker für Schwellenintervalle, Herzfrequenz im Schnitt # bpm",
  "# of # min, easy as planned (#% above # W)": "# von # min, locker wie geplant (#% über # W)",
  "# of # min, hard · no power for interval check": "# von # min, hart · keine Leistung für die Intervallprüfung",
  "# of # min, ridden as hard work, average heart rate # bpm": "# von # min, als harte Arbeit gefahren, Herzfrequenz im Schnitt # bpm",
  "# per side": "# pro Seite",
  "# rest": "# Pause",
  "# rides with power in last # days": "# Fahrten mit Leistung in den letzten # Tagen",
  "# rounds of the circuit": "# Runden des Zirkels",
  "# s per side": "# s pro Seite",
  "# session · # h # · TSS #": "# Einheit · # h # · TSS #",
  "# session · # min · TSS #": "# Einheit · # min · TSS #",
  "# sessions · # h # · TSS #": "# Einheiten · # h # · TSS #",
  "# sessions · # h # · load #": "# Einheiten · # h # · Last #",
  "# sessions · # min · TSS #": "# Einheiten · # min · TSS #",
  "# sessions · # min · load #": "# Einheiten · # min · Last #",
  "# steps": "# Schritte",
  "# weeks ago": "vor # Wochen",
  "# weeks to ¤ (§ # µ)": "# Wochen bis ¤ (§ # µ)",
  "# °C forecast: the usual amounts": "# °C Vorhersage: die üblichen Mengen",
  "# °C · dry · wind # km/h · # h daylight": "# °C · trocken · Wind # km/h · # h Tageslicht",
  "# °C · dry · wind # km/h, gusts # · # h daylight": "# °C · trocken · Wind # km/h, Böen # · # h Tageslicht",
  "# °C · rain # mm (# %) · wind # km/h · # h daylight": "# °C · Regen # mm (# %) · Wind # km/h · # h Tageslicht",
  "# °C · rain # mm (# %) · wind # km/h, gusts # · # h daylight": "# °C · Regen # mm (# %) · Wind # km/h, Böen # · # h Tageslicht",
  "# µ (now)": "# µ (jetzt)",
  "# × # min": "# × # min",
  "# × # min at #–# rpm": "# × # min bei #–# U/min",
  "# × # min with sprints": "# × # min mit Sprints",
  "# × # per side": "# × # pro Seite",
  "# × # s per side": "# × # s pro Seite",
  "# × (# × #/# min) over-unders": "# × (# × #/# min) Over-Unders",
  "#% deep + REM": "#% Tief- + REM-Schlaf",
  "#% deep + REM or more": "#% Tief- + REM-Schlaf oder mehr",
  "#% deep + REM sleep, your usual is #%": "#% Tief- + REM-Schlaf, dein Üblicher liegt bei #%",
  "#% deep + REM sleep; your own usual needs a week of nights": "#% Tief- + REM-Schlaf; dein eigener Normalwert braucht eine Woche an Nächten",
  "#% of # weeks in Z# (aim for #%)": "#% der letzten # Wochen in Z# (Ziel #%)",
  "#% of # weeks in Z# and up (aim for #%)": "#% der letzten # Wochen in Z# und höher (Ziel #%)",
  "#% of max HR on average; load from heart rate (TSS #)": "#% der maximalen Herzfrequenz im Schnitt; Last aus der Herzfrequenz (TSS #)",
  "#% of the ride over # W": "#% der Fahrt über # W",
  "#% of threshold HR on average; load from heart rate (TSS #)": "#% der Schwellenherzfrequenz im Schnitt; Last aus der Herzfrequenz (TSS #)",
  "#+# rhythm: fitness # and no drop in readiness or RPE through week # of # of the last # build blocks": "#+#-Rhythmus: Fitness # und kein Abfall bei Bereitschaft oder RPE bis Woche # in # der letzten # Aufbaublöcke",
  "#+# rhythm: only # of the last # build blocks showed a drop in week #": "#+#-Rhythmus: nur # der letzten # Aufbaublöcke zeigten in Woche # einen Abfall",
  "#+# rhythm: set in your settings": "#+#-Rhythmus: in deinen Einstellungen festgelegt",
  "#+# rhythm: the default until there are two build blocks with readiness or RPE data": "#+#-Rhythmus: der Standard, bis es zwei Aufbaublöcke mit Bereitschafts- oder RPE-Daten gibt",
  "#+# rhythm: your HRV dropped in week # of # of the last # build blocks": "#+#-Rhythmus: deine HRV fiel in Woche # in # der letzten # Aufbaublöcke",
  "#+# rhythm: your key sessions felt harder in week # of the last # build blocks": "#+#-Rhythmus: deine Schlüsseleinheiten fühlten sich in Woche # der letzten # Aufbaublöcke härter an",
  "#+# rhythm: your readiness and RPE held through week # of the last # build blocks": "#+#-Rhythmus: deine Bereitschaft und dein RPE hielten bis Woche # der letzten # Aufbaublöcke",
  "#+# rhythm: your resting heart rate rose in week # of # of the last # build blocks": "#+#-Rhythmus: dein Ruhepuls stieg in Woche # in # der letzten # Aufbaublöcke",
  "#+#: fitness # and no drop in readiness or RPE through week # of # of the last # build blocks": "#+#: Fitness # und kein Abfall bei Bereitschaft oder RPE bis Woche # in # der letzten # Aufbaublöcke",
  "#+#: only # of the last # build blocks showed a drop in week #": "#+#: nur # der letzten # Aufbaublöcke zeigten in Woche # einen Abfall",
  "#+#: set in your settings": "#+#: in deinen Einstellungen festgelegt",
  "#+#: the default until there are two build blocks with readiness or RPE data": "#+#: der Standard, bis es zwei Aufbaublöcke mit Bereitschafts- oder RPE-Daten gibt",
  "#+#: your HRV dropped in week # of # of the last # build blocks": "#+#: deine HRV fiel in Woche # in # der letzten # Aufbaublöcke",
  "#+#: your key sessions felt harder in week # of the last # build blocks": "#+#: deine Schlüsseleinheiten fühlten sich in Woche # der letzten # Aufbaublöcke härter an",
  "#+#: your readiness and RPE held through week # of the last # build blocks": "#+#: deine Bereitschaft und dein RPE hielten bis Woche # der letzten # Aufbaublöcke",
  "#+#: your resting heart rate rose in week # of # of the last # build blocks": "#+#: dein Ruhepuls stieg in Woche # in # der letzten # Aufbaublöcke",
  "#-day load": "#-Tage-Last",
  "#-week mix": "#-Wochen-Mix",
  "#/# hip switch": "#/# Hip Switch",
  "#×# FTP Intervals": "#×# FTP-Intervalle",
  "#–# bpm": "#–# bpm",
  "#–# g carbs per hour": "#–# g Kohlenhydrate pro Stunde",
  "#–# g carbs per hour (sports drink plus a gel), starting in the first # minutes": "#–# g Kohlenhydrate pro Stunde (Sportgetränk plus ein Gel), Start in den ersten # Minuten",
  "#–# g carbs per hour (up to #–# g if your gut is trained to it, glucose + fructose mixes), from the first #–# minutes; #–# ml fluid and #–# mg sodium per hour, more in the heat": "#–# g Kohlenhydrate pro Stunde (bis #–# g, wenn dein Darm daran gewöhnt ist, Glukose-Fruktose-Mischungen), ab den ersten #–# Minuten; #–# ml Flüssigkeit und #–# mg Natrium pro Stunde, bei Hitze mehr",
  "#–# g carbs per hour from the first # minutes, #–# ml fluid per hour": "#–# g Kohlenhydrate pro Stunde ab den ersten # Minuten, #–# ml Flüssigkeit pro Stunde",
  "#–# g/h (aim #)": "#–# g/h (Ziel #)",
  "#–# mg/h": "#–# mg/h",
  "#–# min easy with # × # min building to race effort (RPE #–#) and # × # s sprints, #–# min easy between": "#–# min locker mit # × # min Steigerung bis zur Renn-Intensität (RPE #–#) und # × # s Sprints, dazwischen #–# min locker",
  "#–# min easy with # × # min building to race effort (up to #–# W) and # × # s sprints, #–# min easy between": "#–# min locker mit # × # min Steigerung bis zur Renn-Intensität (bis #–# W) und # × # s Sprints, dazwischen #–# min locker",
  "#–# ml per hour": "#–# ml pro Stunde",
  "#–# ml/h": "#–# ml/h",
  "#–# ms": "#–# ms",
  "#–# rpm": "#–# U/min",
  "**Build week**: you start fresh enough and the recent load is in the safe band, so this week adds about +# fitness points": "**Aufbauwoche**: Du startest frisch genug und die jüngste Last liegt im sicheren Bereich, deshalb bringt diese Woche etwa +# Fitnesspunkte",
  "**FTP test** instead of the threshold intervals: your last hard effort was # months ago, so your FTP of # W is a guess and all power targets depend on it": "**FTP-Test** statt der Schwellenintervalle: Deine letzte harte Belastung liegt # Monate zurück, dein FTP von # W ist also eine Schätzung, und alle Leistungsziele hängen davon ab",
  "**Maintain week**: some fatigue is on board (TSB -#)": "**Erhaltungswoche**: Etwas Müdigkeit ist da (TSB -#)",
  "**Peak week**: race-like quality for ¤ (long rides and sweet spot / threshold durability) at a steady load (about +# fitness point)": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (lange Fahrten und Ausdauer bei Sweet Spot / Schwelle) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "**Peak week**: race-like quality for ¤ (threshold and VO#max for the punchy climbs) at a steady load (about +# fitness point)": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (Schwelle und VO#max für die knackigen Anstiege) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "**Peak week**: race-like quality for ¤ (threshold and VO#max) at a steady load (about +# fitness point)": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (Schwelle und VO#max) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "**Peak week**: race-like quality for ¤ (threshold and VO#max, by heart rate) at a steady load (about +# fitness point)": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (Schwelle und VO#max, nach Herzfrequenz) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "**Peak week**: race-like quality for ¤ (sustained threshold power) at a steady load (about +# fitness point)": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (anhaltende Schwellenleistung) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "**Peak week**: race-like quality for ¤ (VO#max and short, punchy efforts) at a steady load (about +# fitness point)": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (VO#max und kurze, knackige Belastungen) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "**Race week**: ¤ on ¶": "**Rennwoche**: ¤ am ¶",
  "**Re-entry week** after your #-day break (holiday, # µ–# µ): hold the load at about your current fitness with one key session": "**Wiedereinstiegswoche** nach deiner #-tägigen Pause (Urlaub, # µ–# µ): Halte die Last etwa auf deinem aktuellen Fitnessniveau, mit einer Schlüsseleinheit",
  "**Recovery week** after ¤ (last ¶): # easy days first (expected race load ≈ # TSS against fitness #), no intervals until your legs have recovered": "**Erholungswoche** nach ¤ (letzten ¶): zuerst # lockere Tage (erwartete Rennlast ≈ # TSS bei Fitness #), keine Intervalle, bis sich deine Beine erholt haben",
  "**Recovery week** after ¤ (¶): # easy days first (expected race load ≈ # TSS against fitness #), no intervals until your legs have recovered": "**Erholungswoche** nach ¤ (¶): zuerst # lockere Tage (erwartete Rennlast ≈ # TSS bei Fitness #), keine Intervalle, bis sich deine Beine erholt haben",
  "**Recovery week**: # build weeks in a row: time to absorb the work (#+# rhythm: set in your settings)": "**Erholungswoche**: # Aufbauwochen in Folge: Zeit, die Arbeit zu verarbeiten (#+#-Rhythmus: in deinen Einstellungen festgelegt)",
  "**Recovery week**: # build weeks in a row: time to absorb the work (#+# rhythm: your HRV dropped in week # of # of the last # build blocks)": "**Erholungswoche**: # Aufbauwochen in Folge: Zeit, die Arbeit zu verarbeiten (#+#-Rhythmus: deine HRV fiel in Woche # in # der letzten # Aufbaublöcke)",
  "**Recovery week**: # build weeks in a row: time to absorb the work (#+# rhythm: your key sessions felt harder in week # of the last # build blocks)": "**Erholungswoche**: # Aufbauwochen in Folge: Zeit, die Arbeit zu verarbeiten (#+#-Rhythmus: deine Schlüsseleinheiten fühlten sich in Woche # der letzten # Aufbaublöcke härter an)",
  "**Recovery week**: # build weeks in a row: time to absorb the work (#+# rhythm: your resting heart rate rose in week # of # of the last # build blocks)": "**Erholungswoche**: # Aufbauwochen in Folge: Zeit, die Arbeit zu verarbeiten (#+#-Rhythmus: dein Ruhepuls stieg in Woche # in # der letzten # Aufbaublöcke)",
  "**Recovery week**: form is deep (TSB -#)": "**Erholungswoche**: Form ist tief (TSB -#)",
  "**Recovery week**: you marked this week as easy": "**Erholungswoche**: Du hast diese Woche als locker markiert",
  "**Recovery week**: you reported cold symptoms above the neck": "**Erholungswoche**: Du hast Erkältungssymptome oberhalb des Halses gemeldet",
  "**Recovery week**: you reported fever or symptoms below the neck": "**Erholungswoche**: Du hast Fieber oder Symptome unterhalb des Halses gemeldet",
  "**Recovery week**: you're getting back from being ill": "**Erholungswoche**: Du kommst gerade aus einer Krankheit zurück",
  "**Taper week**: ¤ on § # µ": "**Tapering-Woche**: ¤ am § # µ",
  "+# /min vs your usual # /min": "+# /min gegenüber deinen üblichen # /min",
  "+# bpm": "+# bpm",
  "+# bpm vs your usual # bpm": "+# bpm gegenüber deinen üblichen # bpm",
  "+# in # days": "+# in # Tagen",
  "+# vs your # /min baseline": "+# gegenüber deiner Basis von # /min",
  "+# vs your # /min baseline; not enough on its own to change today's plan": "+# gegenüber deiner Basis von # /min; allein nicht genug, um den heutigen Plan zu ändern",
  "+# vs your # bpm baseline": "+# gegenüber deiner Basis von # bpm",
  "-# °C · dry · wind # km/h · # h daylight": "-# °C · trocken · Wind # km/h · # h Tageslicht",
  "< # bpm": "< # bpm",
  "< # bpm in the first hour": "< # bpm in der ersten Stunde",
  "> # bpm by the end of each rep": "> # bpm am Ende jeder Wiederholung",
  "> # bpm late in each rep": "> # bpm spät in jeder Wiederholung",
  "A # min test is planned on ¶": "Ein #-min-Test ist am ¶ geplant",
  "A # min test would reset your targets": "Ein #-min-Test würde deine Ziele neu setzen",
  "A #-minute test gives a real number": "Ein #-Minuten-Test liefert eine echte Zahl",
  "‡ MTB race · # h #": "MTB-Rennen (‡) · # h #",
  "A carb-rich meal #–# h before (about #–# g carbs per kg body weight), low in fibre; a small snack #–# min before": "Eine kohlenhydratreiche Mahlzeit #–# h vorher (etwa #–# g Kohlenhydrate pro kg Körpergewicht), ballaststoffarm; ein kleiner Snack #–# min vorher",
  "A carb-rich snack #–# h before (toast, porridge, a banana or similar)": "Ein kohlenhydratreicher Snack #–# h vorher (Toast, Haferbrei, eine Banane o. Ä.)",
  "A carb-rich snack #–# h before, then a small one # min before": "Ein kohlenhydratreicher Snack #–# h vorher, dann ein kleiner # min vorher",
  "A demanding day for your body uses energy too": "Auch ein fordernder Tag für deinen Körper kostet Energie",
  "A fairly normal day for your body": "Ein ziemlich normaler Tag für deinen Körper",
  "A few easy days first; intervals return once your body has caught up": "Zuerst ein paar lockere Tage; die Intervalle kommen zurück, sobald dein Körper aufgeholt hat",
  "A few sips of sports drink (or a carb mouth rinse) are enough": "Ein paar Schlucke Sportgetränk (oder eine Kohlenhydrat-Mundspülung) reichen",
  "‡ gran fondo · # h #": "Gran Fondo (‡) · # h #",
  "‡ gravel race · # h #": "Gravel-Rennen (‡) · # h #",
  "‡ gravel race · # h # · # m climbing": "Gravel-Rennen (‡) · # h # · # m Anstieg",
  "A guide, not a rule: how you feel on the day beats any number": "Eine Orientierung, keine Regel: Wie du dich am Tag fühlst, schlägt jede Zahl",
  "A normal carb-rich meal #–# h before": "Eine normale, kohlenhydratreiche Mahlzeit #–# h vorher",
  "‡ race, MTB race, § # µ, about # h #": "‡-Rennen, MTB-Rennen, § # µ, etwa # h #",
  "‡ race, gran fondo, § # µ, about # h #": "‡-Rennen, Gran Fondo, § # µ, etwa # h #",
  "‡ race, gravel race, § # µ, about # h #": "‡-Rennen, Gravel-Rennen, § # µ, etwa # h #",
  "‡ race, gravel race, § # µ, about # h # (estimated)": "‡-Rennen, Gravel-Rennen, § # µ, etwa # h # (geschätzt)",
  "‡ race, gravel race, § # µ, about # h #, # m climbing": "‡-Rennen, Gravel-Rennen, § # µ, etwa # h #, # m Anstieg",
  "‡ race, road race, § # µ, about # h #": "‡-Rennen, Straßenrennen, § # µ, etwa # h #",
  "‡ race, road race, § # µ, about # h # (estimated)": "‡-Rennen, Straßenrennen, § # µ, etwa # h # (geschätzt)",
  "‡ race, road race, § # µ, about # h #, # m climbing (estimated)": "‡-Rennen, Straßenrennen, § # µ, etwa # h #, # m Anstieg (geschätzt)",
  "‡ race, run, § # µ, about # h #": "‡-Rennen, Lauf, § # µ, etwa # h #",
  "‡ race, time trial, § # µ, about # h #": "‡-Rennen, Zeitfahren, § # µ, etwa # h #",
  "A rising HRV often goes with good recovery and adaptation to training": "Eine steigende HRV geht oft mit guter Erholung und Anpassung ans Training einher",
  "‡ road race · # h #": "Straßenrennen (‡) · # h #",
  "‡ run · # h #": "Lauf (‡) · # h #",
  "A small carb snack #–# min before": "Ein kleiner Kohlenhydrat-Snack #–# min vorher",
  "A test would give a fresh number": "Ein Test würde eine frische Zahl liefern",
  "‡ time trial · # h #": "Zeitfahren (‡) · # h #",
  "ACWR": "ACWR",
  "ACWR #": "ACWR #",
  "AN": "AN",
  "ATL": "ATL",
  "About # g in total: # bottle, # gels, plus # spare": "Insgesamt etwa # g: # Flasche, # Gels, dazu # Reserve",
  "About # g in total: # bottles, # gels, plus # spare": "Insgesamt etwa # g: # Flaschen, # Gels, dazu # Reserve",
  "About #% less load, no hard intervals, short openers only": "Etwa #% weniger Last, keine harten Intervalle, nur kurze Öffner",
  "Above the rest-day range: keep the rest of the day easy": "Über dem Ruhetag-Bereich: Halte den Rest des Tages locker",
  "Above today's target range": "Über dem heutigen Zielbereich",
  "Above your normal #–# ms this week": "Über deinem Normalbereich von #–# ms diese Woche",
  "Above your usual # ms": "Über deinen üblichen # ms",
  "Above your usual #–# ms for a single night": "Über deinen üblichen #–# ms für eine einzelne Nacht",
  "Above your usual #–# ms for a single reading": "Über deinen üblichen #–# ms bei einer einzelnen Messung",
  "Active Recovery": "Aktive Erholung",
  "Adductors and core": "Adduktoren und Core",
  "Aerobic base first: steady endurance volume and long rides; race-specific work starts about # weeks out": "Zuerst die aerobe Basis: gleichmäßiger Grundlagenumfang und lange Fahrten; die rennspezifische Arbeit beginnt etwa # Wochen vorher",
  "After # kJ you hold #% of your best #-min power": "Nach # kJ hältst du #% deiner besten #-min-Leistung",
  "After # kJ you still hold #% of your best # min power": "Nach # kJ hältst du noch #% deiner besten #-min-Leistung",
  "After the ride": "Nach der Fahrt",
  "Alone, no change to the plan": "Allein keine Änderung am Plan",
  "Alternative: easy run # min at HR #–# bpm": "Alternative: # min locker laufen bei HF #–# bpm",
  "Amounts use the forecast for race day; check again the day before": "Die Mengen nutzen die Vorhersage für den Renntag; prüfe am Vortag noch einmal",
  "Anaerobic intervals": "Anaerobe Intervalle",
  "Anaerobic level #": "Anaerobes Level #",
  "Ask the coach": "Frag den Coach",
  "Assumes you're well again by § # µ": "Geht davon aus, dass du bis § # µ wieder gesund bist",
  "Average HR # · easy rides stay under #": "Herzfrequenz im Schnitt # · lockere Fahrten bleiben unter #",
  "Average ≈ # W": "Schnitt ≈ # W",
  "¤ stays on ¶, not moved to ¶: race days and the days around a race are fixed": "¤ bleibt am ¶ und wird nicht auf ¶ verschoben: Renntage und die Tage um ein Rennen sind fest",
  "Back foot on the bench, front shin upright, lower under control": "Hinteren Fuß auf die Bank, vorderes Schienbein aufrecht, kontrolliert absenken",
  "Back to # next week": "Nächste Woche zurück auf #",
  "Balanced": "Ausgewogen",
  "Balanced mix": "Ausgewogener Mix",
  "Base": "Grundlage",
  "Base · # weeks · § # µ": "Grundlage · # Wochen · § # µ",
  "Bed and wake times vary by about # min this week": "Schlaf- und Aufwachzeiten schwanken diese Woche um etwa # min",
  "Below your normal #–# ms this week": "Unter deinem Normalbereich von #–# ms diese Woche",
  "Below your usual # ms": "Unter deinen üblichen # ms",
  "Below your usual #–# ms": "Unter deinen üblichen #–# ms",
  "Bench or chair": "Bank oder Stuhl",
  "Big day: TSS # is #× your daily fitness load": "Großer Tag: TSS # ist das #-Fache deiner täglichen Fitnesslast",
  "Big day: load # is #× your daily fitness load": "Großer Tag: Last # ist das #-Fache deiner täglichen Fitnesslast",
  "Big gear, smooth and seated, like a long rough climb": "Großer Gang, rund und sitzend, wie an einem langen, rauen Anstieg",
  "Bike check: tyres and pressure, chain, brakes": "Radcheck: Reifen und Luftdruck, Kette, Bremsen",
  "Bike check: tyres and pressure, chain, brakes, sealant, spare tube": "Radcheck: Reifen und Luftdruck, Kette, Bremsen, Dichtmilch, Ersatzschlauch",
  "Bird dog": "Bird Dog",
  "Body in one line, lower with the elbows at about # degrees": "Körper in einer Linie, mit den Ellbogen bei etwa # Grad absenken",
  "Body signals differ": "Körpersignale weichen ab",
  "Bodyweight": "Körpergewicht",
  "Bodyweight, or hands on a bench": "Körpergewicht oder Hände auf einer Bank",
  "Bottles filled, gels in the pockets, number on, a last toilet stop": "Flaschen gefüllt, Gels in den Taschen, Startnummer dran, ein letzter Toilettengang",
  "Break": "Pause",
  "Breakfast #–# h before: #–# g carbs per kg, low fibre": "Frühstück #–# h vorher: #–# g Kohlenhydrate pro kg, ballaststoffarm",
  "Breakfast #–# h before: #–# g carbs per kg, low in fibre": "Frühstück #–# h vorher: #–# g Kohlenhydrate pro kg, ballaststoffarm",
  "Breakfast or a meal #–# h before with about #–# g carbs per kg body weight, low in fibre; a small snack #–# min before": "Frühstück oder eine Mahlzeit #–# h vorher mit etwa #–# g Kohlenhydraten pro kg Körpergewicht, ballaststoffarm; ein kleiner Snack #–# min vorher",
  "Breakfast with #–# g carbs per kg body weight #–# h before": "Frühstück mit #–# g Kohlenhydraten pro kg Körpergewicht #–# h vorher",
  "Breathing rate": "Atemfrequenz",
  "Breathing rate # /min (+# vs your # /min baseline); Wrist temperature +# °C (warmer than your usual nights)": "Atemfrequenz # /min (+# gegenüber deiner Basis von # /min); Handgelenktemperatur +# °C (wärmer als in deinen üblichen Nächten)",
  "Breathing, temperature or sleep differ from your usual": "Atmung, Temperatur oder Schlaf weichen von deinem Üblichen ab",
  "Build": "Aufbau",
  "Build into the range over the first #–# min of each rep instead of starting hard": "Steigere dich in den ersten #–# min jeder Wiederholung in den Bereich, statt hart zu starten",
  "Build week": "Aufbauwoche",
  "Build week: you start fresh enough and the recent load is in the safe band, so this week adds about +# fitness points": "Aufbauwoche: Du startest frisch genug und die jüngste Last liegt im sicheren Bereich, deshalb bringt diese Woche etwa +# Fitnesspunkte",
  "Build · # h # · # key": "Aufbau · # h # · # Schlüssel",
  "Build · # h · # key": "Aufbau · # h · # Schlüssel",
  "Build · # min · # key": "Aufbau · # min · # Schlüssel",
  "Build · # weeks · § # µ": "Aufbau · # Wochen · § # µ",
  "Build · ¤": "Aufbau · ¤",
  "Bulgarian split squat": "Bulgarian Split Squat",
  "CORE": "CORE",
  "CTL": "CTL",
  "Calves": "Waden",
  "Cat-cow": "Katze-Kuh",
  "Chair or bench, dumbbells optional": "Stuhl oder Bank, Kurzhanteln optional",
  "Clamshell": "Clamshell",
  "Climbs": "Anstiege",
  "Close to your usual # ms": "Nahe an deinen üblichen # ms",
  "Close to your usual nights": "Nahe an deinen üblichen Nächten",
  "Cold symptoms: an easy spin at most": "Erkältungssymptome: höchstens locker ausrollen",
  "Cold symptoms: an easy jog at most": "Erkältungssymptome: höchstens locker traben",
  "Cold symptoms: only start if they stay above the neck and you feel fine on race morning; otherwise ride easy or skip it": "Erkältungssymptome: Starte nur, wenn sie oberhalb des Halses bleiben und du dich am Rennmorgen gut fühlst; sonst fahre locker oder lass es aus",
  "Cold symptoms: only start if you feel fine on race morning": "Erkältungssymptome: Starte nur, wenn du dich am Rennmorgen gut fühlst",
  "Completed": "Erledigt",
  "Consistency": "Regelmäßigkeit",
  "Copenhagen plank": "Copenhagen Plank",
  "Core": "Core",
  "Core & stability": "Core & Stabilität",
  "Core / strength": "Core / Kraft",
  "Core / strength session (# min): counts toward your # core sessions a week": "Core-/Krafteinheit (# min): zählt zu deinen # Core-Einheiten pro Woche",
  "Core · # min": "Core · # min",
  "Cut to # min to fit your time": "Auf # min gekürzt, damit es in deine Zeit passt",
  "Cut to # min to fit your time, so no late efforts today": "Auf # min gekürzt, damit es in deine Zeit passt, deshalb heute keine späten Belastungen",
  "Daily scores": "Tageswerte",
  "Day before: #–# g carbs per kg body weight, low in fibre": "Am Vortag: #–# g Kohlenhydrate pro kg Körpergewicht, ballaststoffarm",
  "Day so far": "Bisheriger Tag",
  "Days too similar": "Tage zu ähnlich",
  "Daytime HRV": "HRV tagsüber",
  "Daytime heart rate": "Herzfrequenz tagsüber",
  "Dead bug": "Dead Bug",
  "Deep + REM": "Tief + REM",
  "Deload week: mobility only": "Entlastungswoche: nur Mobilität",
  "Do it, but cut the main set": "Mach sie, aber kürze den Hauptteil",
  "Do it, but cut the main set by a third": "Mach sie, aber kürze den Hauptteil um ein Drittel",
  "Do it, but cut the main set by a…": "Mach sie, aber kürze den Hauptteil um …",
  "Do not go over the top band early: it costs more at the end than it gains": "Geh nicht früh über das obere Band: Es kostet am Ende mehr, als es bringt",
  "Don't chase it": "Hol es nicht nach",
  "Don't chase them": "Hol sie nicht nach",
  "Don't cram it in; next week's plan starts fresh": "Quetsch es nicht dazu; der Plan der nächsten Woche beginnt frisch",
  "Done for today": "Für heute erledigt",
  "Dowel or broom handle": "Stab oder Besenstiel",
  "Down from #% in the # days before": "Runter von #% in den # Tagen davor",
  "Drifted into the grey zone: #% in Z#–Z#": "In die graue Zone gerutscht: #% in Z#–Z#",
  "Drink about # ml more per hour (#–# ml in total) and add #–# mg sodium per hour": "Trinke etwa # ml mehr pro Stunde (insgesamt #–# ml) und nimm #–# mg Natrium pro Stunde dazu",
  "Drink about # ml more per hour (up to # litre an hour) with #–# mg sodium per hour, start well hydrated, take cold bottles and ride the first part easy; if your heart rate drifts up, ease off": "Trinke etwa # ml mehr pro Stunde (bis zu # Liter pro Stunde) mit #–# mg Natrium pro Stunde, starte gut hydriert, nimm kalte Flaschen mit und fahre den ersten Teil locker; wenn deine Herzfrequenz nach oben driftet, nimm raus",
  "Drive through the heels, squeeze at the top, ribs down": "Über die Fersen drücken, oben anspannen, Rippen runter",
  "Dumbbell or kettlebell, or bodyweight": "Kurzhantel oder Kettlebell, oder Körpergewicht",
  "Dumbbell, band or a full bag": "Kurzhantel, Band oder ein voller Rucksack",
  "Duration": "Dauer",
  "END": "END",
  "Ease back in after being sick": "Nach der Krankheit langsam wieder einsteigen",
  "Ease off": "Nimm raus",
  "Ease off if your knees complain": "Nimm raus, wenn die Knie sich melden",
  "Easy day: keep it light": "Lockerer Tag: Halte es leicht",
  "Easy recovery after the race": "Lockere Erholung nach dem Rennen",
  "Easy recovery after the race, day # of #": "Lockere Erholung nach dem Rennen, Tag # von #",
  "Easy riding at most until you feel well again; no intervals, no core": "Höchstens locker fahren, bis du dich wieder gut fühlst; keine Intervalle, kein Core",
  "Easy share #%": "Anteil locker #%",
  "Easy share low": "Anteil locker niedrig",
  "Easy spin or rest today": "Heute locker ausrollen oder Pause",
  "Easy spin so tomorrow's VO#max session lands": "Locker ausrollen, damit die VO#max-Einheit morgen sitzt",
  "Easy spin so tomorrow's gravel session lands": "Locker ausrollen, damit die Gravel-Einheit morgen sitzt",
  "Easy spin so tomorrow's sweet spot session lands": "Locker ausrollen, damit die Sweet-Spot-Einheit morgen sitzt",
  "Easy spin so tomorrow's threshold session lands": "Locker ausrollen, damit die Schwelleneinheit morgen sitzt",
  "Easy spin so ¶'s threshold session lands": "Locker ausrollen, damit die Schwelleneinheit am ¶ sitzt",
  "Easy spin: threshold moves to §": "Locker ausrollen: Die Schwelle wandert auf §",
  "Eat #–# g carbs per hour from the start": "Iss ab dem Start #–# g Kohlenhydrate pro Stunde",
  "Eat and drink by the clock (every #–# min), not when you feel hungry": "Iss und trink nach der Uhr (alle #–# min), nicht erst bei Hunger",
  "Eat normal, familiar, carb-rich meals": "Iss normale, vertraute, kohlenhydratreiche Mahlzeiten",
  "Eat: #–# g carbs per kg body weight, low in fibre, familiar food": "Essen: #–# g Kohlenhydrate pro kg Körpergewicht, ballaststoffarm, vertraute Kost",
  "Efficiency factor #, +#% vs your #-week outdoor steady-ride norm: aerobic fitness showing": "Effizienzfaktor #, +#% gegenüber deiner #-Wochen-Norm für gleichmäßige Fahrten im Freien: die aerobe Fitness zeigt sich",
  "Efforts at threshold raise the power you can hold": "Belastungen an der Schwelle heben die Leistung, die du halten kannst",
  "Efforts late in a long ride: power when you are tired": "Belastungen spät in einer langen Fahrt: Leistung, wenn du müde bist",
  "Elbows under the shoulders, body in one straight line; breathe out slowly": "Ellbogen unter den Schultern, Körper in einer geraden Linie; langsam ausatmen",
  "Endurance": "Grundlagenausdauer",
  "Endurance + openers": "Grundlagenausdauer + Öffner",
  "Endurance + openers moved to ¶ instead of ¶: race days and the days around a race are fixed": "Grundlagenausdauer + Öffner wandern auf ¶ statt ¶: Renntage und die Tage um ein Rennen sind fest",
  "Endurance by intensity factor # (no power stream for zone detail)": "Grundlagenausdauer nach Intensitätsfaktor # (kein Leistungsstream für Zonendetails)",
  "Endurance stays on ¶, not moved to § # µ: sessions move within their week only": "Grundlagenausdauer bleibt am ¶ und wird nicht auf § # µ verschoben: Einheiten werden nur innerhalb ihrer Woche verschoben",
  "Energy needs a readiness or sleep score for today": "Energie braucht einen Bereitschafts- oder Schlafwert für heute",
  "Enough left; pace the rest of the day": "Genug übrig; teile den Rest des Tages ein",
  "Enough sleep": "Genug Schlaf",
  "Every surge as strong as the first": "Jeder Antritt so stark wie der erste",
  "Expected intensity: IF about # over the whole race": "Erwartete Intensität: IF etwa # über das gesamte Rennen",
  "FTP": "FTP",
  "FTP # W (confidence high) · threshold HR # bpm · max HR # · data until § # µ": "FTP # W (Zuverlässigkeit hoch) · Schwellen-HF # bpm · max. HF # · Daten bis § # µ",
  "FTP # W (confidence low) · threshold HR # bpm · max HR # · data until § # µ": "FTP # W (Zuverlässigkeit niedrig) · Schwellen-HF # bpm · max. HF # · Daten bis § # µ",
  "FTP # W (confidence medium) · threshold HR # bpm · max HR # · data until § # µ": "FTP # W (Zuverlässigkeit mittel) · Schwellen-HF # bpm · max. HF # · Daten bis § # µ",
  "FTP # W (set manually) · threshold HR # bpm · max HR # · data until § # µ": "FTP # W (manuell gesetzt) · Schwellen-HF # bpm · max. HF # · Daten bis § # µ",
  "FTP # W · high confidence": "FTP # W · hohe Zuverlässigkeit",
  "FTP # W · low confidence": "FTP # W · niedrige Zuverlässigkeit",
  "FTP # W · medium confidence": "FTP # W · mittlere Zuverlässigkeit",
  "FTP # W · set by you": "FTP # W · von dir gesetzt",
  "FTP # W · threshold HR # bpm · max HR # · data until § # µ": "FTP # W · Schwellen-HF # bpm · max. HF # · Daten bis § # µ",
  "FTP Builder: Active Recovery": "FTP Builder: Aktive Erholung",
  "FTP test (# min)": "FTP-Test (# min)",
  "FTP test due": "FTP-Test fällig",
  "FTP test: your estimate is a guess, a real number sets your targets": "FTP-Test: Deine Schätzung ist geraten, eine echte Zahl legt deine Ziele fest",
  "FTP, the power you can hold for about an hour, # W · threshold HR # bpm · max HR # · data until § # µ": "FTP, die Leistung, die du etwa eine Stunde halten kannst, # W · Schwellen-HF # bpm · max. HF # · Daten bis § # µ",
  "Fair": "Mittel",
  "Fair fatigue resistance: long rides with late efforts build it": "Mittlere Ermüdungsresistenz: Lange Fahrten mit späten Belastungen bauen sie auf",
  "Fair: # h of your # h need": "Mittel: # h von deinem Bedarf von # h",
  "Fair: # h short of your need over the last # nights": "Mittel: # h unter deinem Bedarf in den letzten # Nächten",
  "Fairly reliable: the latest hard effort was # weeks ago": "Ziemlich verlässlich: Die letzte harte Belastung war vor # Wochen",
  "Fairly reliable: the latest hard effort was # weeks ago, and it is the only one in # weeks": "Ziemlich verlässlich: Die letzte harte Belastung war vor # Wochen und ist die einzige in # Wochen",
  "Familiar food only; carbs mostly from rice, pasta, bread, potatoes, fruit": "Nur vertraute Kost; Kohlenhydrate vor allem aus Reis, Nudeln, Brot, Kartoffeln, Obst",
  "Far below your usual #–# ms": "Weit unter deinen üblichen #–# ms",
  "Fatigue": "Müdigkeit",
  "Feet together, knees open without rolling the pelvis back": "Füße zusammen, Knie öffnen, ohne das Becken nach hinten zu kippen",
  "Finish every interval before the targets go up": "Bring jedes Intervall zu Ende, bevor die Ziele steigen",
  "Fitness": "Fitness",
  "Fitness +#": "Fitness +#",
  "Fitness dropping (fine if it was a planned recovery week)": "Fitness sinkt (in Ordnung, wenn es eine geplante Erholungswoche war)",
  "Fitness dropping (fine if it was a planned recovery week); easy share only #% (aim for about #%)": "Fitness sinkt (in Ordnung, wenn es eine geplante Erholungswoche war); Anteil locker nur #% (Ziel etwa #%)",
  "Fitness dropping (fine if it was a planned recovery week); easy share only #% (aim for about #%); no long ride of # h or more": "Fitness sinkt (in Ordnung, wenn es eine geplante Erholungswoche war); Anteil locker nur #% (Ziel etwa #%); keine lange Fahrt von # h oder mehr",
  "Fitness dropping (fine if it was a planned recovery week); load well below your recent level": "Fitness sinkt (in Ordnung, wenn es eine geplante Erholungswoche war); Last deutlich unter deinem jüngsten Niveau",
  "Fitness dropping (fine if it was a planned recovery week); load well below your recent level; easy share only #% (aim for about #%)": "Fitness sinkt (in Ordnung, wenn es eine geplante Erholungswoche war); Last deutlich unter deinem jüngsten Niveau; Anteil locker nur #% (Ziel etwa #%)",
  "Fitness dropping (fine if it was a planned recovery week); load well below your recent level; no quality session": "Fitness sinkt (in Ordnung, wenn es eine geplante Erholungswoche war); Last deutlich unter deinem jüngsten Niveau; keine Qualitätseinheit",
  "Fitness dropping (fine if it was a planned recovery week); no quality session; no long ride of # h or more": "Fitness sinkt (in Ordnung, wenn es eine geplante Erholungswoche war); keine Qualitätseinheit; keine lange Fahrt von # h oder mehr",
  "Fitness ramp too steep (over +# CTL/week): injury and illness risk; too much grey-zone riding (#% in Z#); load rising quickly against the last # weeks": "Fitnessanstieg zu steil (über +# CTL/Woche): Verletzungs- und Krankheitsrisiko; zu viel Fahren in der grauen Zone (#% in Z#); Last steigt schnell gegenüber den letzten # Wochen",
  "Fitness ramp too steep (over +# CTL/week): injury and illness risk; too much grey-zone riding (#% in Z#); no long ride of # h or more": "Fitnessanstieg zu steil (über +# CTL/Woche): Verletzungs- und Krankheitsrisiko; zu viel Fahren in der grauen Zone (#% in Z#); keine lange Fahrt von # h oder mehr",
  "Fitness −#": "Fitness −#",
  "Fitted to your # h this week: no ride on ¦, short key sessions, a shorter long ride": "An deine # h diese Woche angepasst: keine Fahrt am ¦, kurze Schlüsseleinheiten, eine kürzere lange Fahrt",
  "Fitted to your # h this week: shorter endurance rides": "An deine # h diese Woche angepasst: kürzere Grundlagenfahrten",
  "Fitted to your # h this week: shorter endurance rides, no ride on ¦": "An deine # h diese Woche angepasst: kürzere Grundlagenfahrten, keine Fahrt am ¦",
  "Fitted to your # h this week: shorter endurance rides, no ride on ¦, short key sessions, a shorter long ride": "An deine # h diese Woche angepasst: kürzere Grundlagenfahrten, keine Fahrt am ¦, kurze Schlüsseleinheiten, eine kürzere lange Fahrt",
  "Fitted to your # h this week: shorter endurance rides, no ride on §": "An deine # h diese Woche angepasst: kürzere Grundlagenfahrten, keine Fahrt am §",
  "Fitted to your # h this week: shorter endurance rides, no ride on §, short key sessions, a shorter long ride": "An deine # h diese Woche angepasst: kürzere Grundlagenfahrten, keine Fahrt am §, kurze Schlüsseleinheiten, eine kürzere lange Fahrt",
  "Fitted to your # h this week: shorter endurance rides, no ride on §, short key sessions, a shorter long ride, one key session dropped": "An deine # h diese Woche angepasst: kürzere Grundlagenfahrten, keine Fahrt am §, kurze Schlüsseleinheiten, eine kürzere lange Fahrt, eine Schlüsseleinheit gestrichen",
  "Fitted to your # h: no ride on ¦": "An deine # h angepasst: keine Fahrt am ¦",
  "Fitted to your # h: no ride on ¦, short key sessions, a shorter long ride": "An deine # h angepasst: keine Fahrt am ¦, kurze Schlüsseleinheiten, eine kürzere lange Fahrt",
  "Fitted to your # h: shorter endurance rides": "An deine # h angepasst: kürzere Grundlagenfahrten",
  "Fitted to your # h: shorter endurance rides, no ride on ¦": "An deine # h angepasst: kürzere Grundlagenfahrten, keine Fahrt am ¦",
  "Fitted to your # h: shorter endurance rides, no ride on ¦, short key sessions, a shorter long ride": "An deine # h angepasst: kürzere Grundlagenfahrten, keine Fahrt am ¦, kurze Schlüsseleinheiten, eine kürzere lange Fahrt",
  "Fitted to your # h: shorter endurance rides, no ride on §": "An deine # h angepasst: kürzere Grundlagenfahrten, keine Fahrt am §",
  "Fitted to your # h: shorter endurance rides, no ride on §, short key sessions, a shorter long ride": "An deine # h angepasst: kürzere Grundlagenfahrten, keine Fahrt am §, kurze Schlüsseleinheiten, eine kürzere lange Fahrt",
  "Fitted to your # h: shorter endurance rides, no ride on §, short key sessions, a shorter long ride, one key session dropped": "An deine # h angepasst: kürzere Grundlagenfahrten, keine Fahrt am §, kurze Schlüsseleinheiten, eine kürzere lange Fahrt, eine Schlüsseleinheit gestrichen",
  "Fitted to your # min: shorter endurance rides, no ride on ¦": "An deine # min angepasst: kürzere Grundlagenfahrten, keine Fahrt am ¦",
  "Flat and rolling": "Flach und wellig",
  "Focus for ¤: long rides and sweet spot / threshold durability": "Fokus für ¤: lange Fahrten und Ausdauer bei Sweet Spot / Schwelle",
  "Focus for ¤: threshold and VO#max": "Fokus für ¤: Schwelle und VO#max",
  "Focus for ¤: threshold and VO#max for the punchy climbs": "Fokus für ¤: Schwelle und VO#max für die knackigen Anstiege",
  "Focus for ¤: threshold and VO#max, by heart rate": "Fokus für ¤: Schwelle und VO#max, nach Herzfrequenz",
  "Focus for ¤: sustained threshold power": "Fokus für ¤: anhaltende Schwellenleistung",
  "Focus for ¤: VO#max and short, punchy efforts": "Fokus für ¤: VO#max und kurze, knackige Belastungen",
  "For your # h # gravel race: surges and late efforts build fatigue resistance": "Für dein Gravel-Rennen von # h #: Antritte und späte Belastungen bauen Ermüdungsresistenz auf",
  "For your # h gran fondo: surges and late efforts build fatigue resistance": "Für deinen Gran Fondo von # h: Antritte und späte Belastungen bauen Ermüdungsresistenz auf",
  "For your # h gravel race: surges and late efforts build fatigue resistance": "Für dein Gravel-Rennen von # h: Antritte und späte Belastungen bauen Ermüdungsresistenz auf",
  "For your # h road race: surges and late efforts build fatigue resistance": "Für dein Straßenrennen von # h: Antritte und späte Belastungen bauen Ermüdungsresistenz auf",
  "Form": "Form",
  "Fresh": "Frisch",
  "Fuel prep: mix # bottle, count # gels, pack spares": "Verpflegung vorbereiten: # Flasche mischen, # Gels abzählen, Reserve einpacken",
  "Fuel prep: mix # bottles, count # gels, pack spares": "Verpflegung vorbereiten: # Flaschen mischen, # Gels abzählen, Reserve einpacken",
  "Fuel: #–# g carbs per hour": "Verpflegung: #–# g Kohlenhydrate pro Stunde",
  "Fuel: about # g carbs per hour": "Verpflegung: etwa # g Kohlenhydrate pro Stunde",
  "Fuelling": "Verpflegung",
  "Fuelling for ¤: #–# g carbs per hour (sports drink plus a gel), starting in the first # minutes": "Verpflegung für ¤: #–# g Kohlenhydrate pro Stunde (Sportgetränk plus ein Gel), Start in den ersten # Minuten",
  "Fuelling for ¤: #–# g carbs per hour (up to #–# g if your gut is trained to it, glucose + fructose mixes), from the first #–# minutes; #–# ml fluid and #–# mg sodium per hour, more in the heat": "Verpflegung für ¤: #–# g Kohlenhydrate pro Stunde (bis #–# g, wenn dein Darm daran gewöhnt ist, Glukose-Fruktose-Mischungen), ab den ersten #–# Minuten; #–# ml Flüssigkeit und #–# mg Natrium pro Stunde, bei Hitze mehr",
  "Fuelling for ¤: #–# g carbs per hour from the first # minutes, #–# ml fluid per hour": "Verpflegung für ¤: #–# g Kohlenhydrate pro Stunde ab den ersten # Minuten, #–# ml Flüssigkeit pro Stunde",
  "Fuelling for ¤: Under an hour: no food needed during the race; a few sips of sports drink (or a carb mouth rinse) are enough": "Verpflegung für ¤: Unter einer Stunde: Während des Rennens ist kein Essen nötig; ein paar Schlucke Sportgetränk (oder eine Kohlenhydrat-Mundspülung) reichen",
  "Fuelling: #–# g carbs per hour (sports drink plus a gel), starting in the first # minutes": "Verpflegung: #–# g Kohlenhydrate pro Stunde (Sportgetränk plus ein Gel), Start in den ersten # Minuten",
  "Fuelling: #–# g carbs per hour (up to #–# g if your gut is trained to it, glucose + fructose mixes), from the first #–# minutes; #–# ml fluid and #–# mg sodium per hour, more in the heat": "Verpflegung: #–# g Kohlenhydrate pro Stunde (bis #–# g, wenn dein Darm daran gewöhnt ist, Glukose-Fruktose-Mischungen), ab den ersten #–# Minuten; #–# ml Flüssigkeit und #–# mg Natrium pro Stunde, bei Hitze mehr",
  "Fuelling: #–# g carbs per hour from the first # minutes, #–# ml fluid per hour": "Verpflegung: #–# g Kohlenhydrate pro Stunde ab den ersten # Minuten, #–# ml Flüssigkeit pro Stunde",
  "Fuelling: Under an hour: no food needed during the race; a few sips of sports drink (or a carb mouth rinse) are enough": "Verpflegung: Unter einer Stunde: Während des Rennens ist kein Essen nötig; ein paar Schlucke Sportgetränk (oder eine Kohlenhydrat-Mundspülung) reichen",
  "Full range: heel below the step, rise onto the ball of the foot, slow down": "Voller Bewegungsumfang: Ferse unter die Stufe, auf den Ballen hochdrücken, langsam absenken",
  "GRV": "GRV",
  "Get fitter and keep the week on track, in plain words": "Fitter werden und die Woche im Plan halten, in einfachen Worten",
  "Get up # h before the start; a drink of water straight away": "Steh # h vor dem Start auf; trink gleich ein Glas Wasser",
  "Getting back after being ill: keep it easy": "Zurück nach der Krankheit: Halte es locker",
  "Getting back after being ill: keep it easy today": "Zurück nach der Krankheit: Halte es heute locker",
  "Glute bridge": "Glute Bridge",
  "Go by feel and ease off if the session feels harder than usual": "Fahr nach Gefühl und nimm raus, wenn sich die Einheit härter anfühlt als sonst",
  "Go by feel, not heart rate": "Fahr nach Gefühl, nicht nach Herzfrequenz",
  "Go by feel: heart rate can't catch up in # min": "Fahr nach Gefühl: Die Herzfrequenz kommt in # min nicht hinterher",
  "Go easy: you said you're sick": "Mach es locker: Du hast gesagt, du bist krank",
  "Go: VO#max day": "Los: VO#max-Tag",
  "Go: short VO#max day": "Los: kurzer VO#max-Tag",
  "Go: short sweet spot day": "Los: kurzer Sweet-Spot-Tag",
  "Go: short threshold day": "Los: kurzer Schwellentag",
  "Go: sweet spot day": "Los: Sweet-Spot-Tag",
  "Go: threshold day": "Los: Schwellentag",
  "Goblet squat": "Goblet Squat",
  "Good": "Gut",
  "Good fatigue resistance": "Gute Ermüdungsresistenz",
  "Good: # h of your # h need": "Gut: # h von deinem Bedarf von # h",
  "Good: # h of your # h need (more after yesterday's training)": "Gut: # h von deinem Bedarf von # h (nach dem gestrigen Training mehr)",
  "Good: #% deep + REM sleep, your usual is #%": "Gut: #% Tief- + REM-Schlaf, dein Üblicher liegt bei #%",
  "Gravel level #": "Gravel-Level #",
  "Gravel surges #/#": "Gravel-Antritte #/#",
  "Gravel surges #/# (short)": "Gravel-Antritte #/# (kurz)",
  "Great": "Sehr gut",
  "Great: # h of your # h need": "Sehr gut: # h von deinem Bedarf von # h",
  "Great: # h of your # h need (more after yesterday's training)": "Sehr gut: # h von deinem Bedarf von # h (nach dem gestrigen Training mehr)",
  "Grey zone": "Graue Zone",
  "Grey zone #%": "Graue Zone #%",
  "Gut training: practise this plan on long rides before ¤, so the same intake works on race day": "Darmtraining: Übe diesen Plan vor ¤ auf langen Fahrten, damit dieselbe Aufnahme am Renntag funktioniert",
  "HR # (#% LTHR) · # rpm": "HF # (#% LTHF) · # U/min",
  "HR # (#% LTHR) · EF # · # rpm · RE #": "HF # (#% LTHF) · EF # · # U/min · RE #",
  "HR # (#%)": "HF # (#%)",
  "HR # (#%) · # rpm": "HF # (#%) · # U/min",
  "HR # (#%) · EF # · # rpm · RE #": "HF # (#%) · EF # · # U/min · RE #",
  "HR #–# bpm": "HF #–# bpm",
  "HR < # bpm": "HF < # bpm",
  "HR < # bpm in the first hour": "HF < # bpm in der ersten Stunde",
  "HR > # bpm by the end of each rep": "HF > # bpm am Ende jeder Wiederholung",
  "HR > # bpm late in each rep": "HF > # bpm spät in jeder Wiederholung",
  "HRV": "HRV",
  "HRV # ms": "HRV # ms",
  "HRV below normal": "HRV unter normal",
  "HRV below your normal range": "HRV unter deinem Normalbereich",
  "HRV is below your normal range": "Die HRV liegt unter deinem Normalbereich",
  "HRV is steady at # ms, a little above your usual range of #–# ms, but not a clear change yet": "Die HRV ist stabil bei # ms, etwas über deinem üblichen Bereich von #–# ms, aber noch keine klare Veränderung",
  "HRV is steady at # ms, a little below your usual range of #–# ms, but not a clear change yet": "Die HRV ist stabil bei # ms, etwas unter deinem üblichen Bereich von #–# ms, aber noch keine klare Veränderung",
  "HRV is steady at # ms, inside your usual range of #–# ms": "Die HRV ist stabil bei # ms, innerhalb deines üblichen Bereichs von #–# ms",
  "HRV today": "HRV heute",
  "HRV today # ms (below normal)": "HRV heute # ms (unter normal)",
  "HRV today # ms (far below normal)": "HRV heute # ms (weit unter normal)",
  "HRV well below normal": "HRV deutlich unter normal",
  "HRV well below your normal range: recovery is lagging behind the load": "HRV deutlich unter deinem Normalbereich: Die Erholung hinkt der Last hinterher",
  "HRV, #-day average": "HRV, #-Tage-Schnitt",
  "HRV, #-day average # ms (your normal range is #–# ms)": "HRV, #-Tage-Schnitt # ms (dein Normalbereich ist #–# ms)",
  "HRV, #-day average # ms (your normal range is #–# ms); HRV today # ms (below normal)": "HRV, #-Tage-Schnitt # ms (dein Normalbereich ist #–# ms); HRV heute # ms (unter normal)",
  "HRV, #-day average # ms (your normal range is #–# ms); HRV today # ms (far below normal)": "HRV, #-Tage-Schnitt # ms (dein Normalbereich ist #–# ms); HRV heute # ms (weit unter normal)",
  "HRV, #-day average # ms (your normal range is #–# ms); HRV today # ms (far below normal); Resting heart rate # bpm (+# vs your # bpm baseline); Sleep last night # h # (#-day average # h #)": "HRV, #-Tage-Schnitt # ms (dein Normalbereich ist #–# ms); HRV heute # ms (weit unter normal); Ruhepuls # bpm (+# gegenüber deiner Basis von # bpm); Schlaf letzte Nacht # h # (#-Tage-Schnitt # h #)",
  "HRV, heart rate and sleep are all in your normal range": "HRV, Herzfrequenz und Schlaf liegen alle in deinem Normalbereich",
  "Hamstrings and glutes": "Beinbeuger und Gesäß",
  "Hard ride": "Harte Fahrt",
  "Health": "Gesundheit",
  "Health trend": "Gesundheitstrend",
  "Health trends": "Gesundheitstrends",
  "Heart rate bands are % of your # bpm threshold; use effort (RPE) too, HR lags on short climbs": "Die Herzfrequenzbereiche sind % deiner Schwelle von # bpm; nutze auch das Anstrengungsgefühl (RPE), die HF hinkt an kurzen Anstiegen hinterher",
  "Heart rate drifts up over the hours and in the heat; hold the power or effort, not the number": "Die Herzfrequenz driftet über die Stunden und in der Hitze nach oben; halte die Leistung oder die Anstrengung, nicht die Zahl",
  "Heart rate lags behind the effort: it should pass # bpm by the end of each rep, not at the start": "Die Herzfrequenz hinkt der Anstrengung hinterher: Sie sollte # bpm am Ende jeder Wiederholung überschreiten, nicht am Anfang",
  "Heart-rate mode chosen in your settings": "Herzfrequenz-Modus in deinen Einstellungen gewählt",
  "Heart-rate mode · threshold HR # bpm (calibrated from your power data) · max HR # · data until § # µ": "Herzfrequenz-Modus · Schwellen-HF # bpm (aus deinen Leistungsdaten kalibriert) · max. HF # · Daten bis § # µ",
  "Heavier with each step: add load when the last reps are still clean": "Mit jeder Stufe schwerer: Steigere die Last, wenn die letzten Wiederholungen noch sauber sind",
  "Held at a maintain week instead of a build week: HRV, resting heart rate or sleep have drifted the wrong way together (see Trends)": "Als Erhaltungswoche statt Aufbauwoche gehalten: HRV, Ruhepuls oder Schlaf sind gemeinsam in die falsche Richtung gedriftet (siehe Trends)",
  "High": "Hoch",
  "High strain today": "Hohe Belastung heute",
  "Hinge at the hip, back flat, reach toward the floor; balance on the standing leg": "In der Hüfte beugen, Rücken gerade, Richtung Boden greifen; auf dem Standbein balancieren",
  "Hip flexor stretch": "Hüftbeuger-Dehnung",
  "Hip hinge drill": "Hip-Hinge-Übung",
  "Hips and glutes": "Hüfte und Gesäß",
  "Hold the band; only with # min to go and good legs, go to the top": "Bleib im Band; erst mit # min Rest und guten Beinen geh ans obere Ende",
  "Hold the load steady and keep the quality": "Halte die Last stabil und die Qualität hoch",
  "Holiday (# µ–# µ): no training planned": "Urlaub (# µ–# µ): kein Training geplant",
  "Holiday · no training": "Urlaub · kein Training",
  "Holiday: no training planned": "Urlaub: kein Training geplant",
  "Holiday: no training today": "Urlaub: heute kein Training",
  "Hot or humid day: add about # ml an hour": "Heißer oder schwüler Tag: Nimm etwa # ml pro Stunde mehr",
  "Hot, # °C: more drink and salt, cold bottles, start easy": "Heiß, # °C: mehr trinken und Salz, kalte Flaschen, locker starten",
  "Hot: # °C forecast during the ride": "Heiß: # °C Vorhersage während der Fahrt",
  "Hour #": "Stunde #",
  "Hours #–#": "Stunden #–#",
  "IF # · easy rides stay under #": "IF # · lockere Fahrten bleiben unter #",
  "IF #–#": "IF #–#",
  "If it goes well, your power zones update with the new FTP": "Wenn es gut läuft, passen sich deine Leistungszonen an den neuen FTP an",
  "If you feel good, put a short version into the long ride on § # µ: after a #-min warm-up, # × # min hard with # min easy, then ride the rest in Z#": "Wenn du dich gut fühlst, baue eine kurze Version in die lange Fahrt am § # µ ein: nach # min Einfahren # × # min hart mit # min locker, den Rest dann in Z# fahren",
  "If you prefer to keep the long endurance ride today: # h # indoors, steady Z# (about # TSS)": "Wenn du die lange Grundlagenfahrt heute behalten willst: # h # drinnen, gleichmäßig Z# (ca. # TSS)",
  "In the last hour: # × # min at sweet spot (#–# W), # min easy between": "In der letzten Stunde: # × # min im Sweet Spot (#–# W), dazwischen # min locker",
  "In the last hour: # × # min at tempo (#–# W), # min easy between": "In der letzten Stunde: # × # min im Tempo (#–# W), dazwischen # min locker",
  "In the last hour: # × # min at tempo (#–# bpm), # min easy between": "In der letzten Stunde: # × # min im Tempo (#–# bpm), dazwischen # min locker",
  "In the mini-taper: day # of #": "Im Mini-Tapering: Tag # von #",
  "In the rest-day range": "Im Ruhetag-Bereich",
  "In the taper: day # of #": "Im Tapering: Tag # von #",
  "In today's target range": "Im heutigen Zielbereich",
  "Insights": "Einblicke",
  "Interruptions": "Unterbrechungen",
  "Interval detail needs a power stream": "Intervalldetails brauchen einen Leistungsstream",
  "It starts once there are about # weeks of Apple Health data": "Es startet, sobald etwa # Wochen an Apple-Health-Daten vorliegen",
  "Keep easy days easy": "Halte lockere Tage locker",
  "Keep easy days under # W": "Halte lockere Tage unter # W",
  "Keep easy days under # bpm": "Halte lockere Tage unter # bpm",
  "Keep endurance days strictly below # W / # bpm and put the intensity into the key sessions": "Halte Grundlagentage strikt unter # W / # bpm und leg die Intensität in die Schlüsseleinheiten",
  "Keep endurance days strictly below # bpm and put the intensity into the key sessions": "Halte Grundlagentage strikt unter # bpm und leg die Intensität in die Schlüsseleinheiten",
  "Keep endurance rides under # W": "Halte Grundlagenfahrten unter # W",
  "Keep heart rate below # bpm; ease off on climbs instead of pushing into tempo": "Halte die Herzfrequenz unter # bpm; nimm an Anstiegen raus, statt ins Tempo zu drücken",
  "Keep it steady so tomorrow's VO#max session lands": "Fahr gleichmäßig, damit die VO#max-Einheit morgen sitzt",
  "Keep it steady so tomorrow's anaerobic session lands": "Fahr gleichmäßig, damit die anaerobe Einheit morgen sitzt",
  "Keep it steady so tomorrow's gravel session lands": "Fahr gleichmäßig, damit die Gravel-Einheit morgen sitzt",
  "Keep it steady so tomorrow's sweet spot session lands": "Fahr gleichmäßig, damit die Sweet-Spot-Einheit morgen sitzt",
  "Keep it steady so tomorrow's threshold session lands": "Fahr gleichmäßig, damit die Schwelleneinheit morgen sitzt",
  "Keep it steady so ¶'s VO#max session lands": "Fahr gleichmäßig, damit die VO#max-Einheit am ¶ sitzt",
  "Keep it steady so ¶'s threshold session lands": "Fahr gleichmäßig, damit die Schwelleneinheit am ¶ sitzt",
  "Keep it truly easy": "Halte es wirklich locker",
  "Keep the band, then give what is left in the last # min": "Bleib im Band und gib dann in den letzten # min, was noch da ist",
  "Keep this one below the cap, also on climbs": "Halte diese unter der Obergrenze, auch an Anstiegen",
  "Keeps you sharp without adding fatigue": "Hält dich spritzig, ohne Müdigkeit aufzubauen",
  "Key session missed": "Schlüsseleinheit verpasst",
  "Key session too easy": "Schlüsseleinheit zu locker",
  "Key sessions off plan": "Schlüsseleinheiten nicht nach Plan",
  "Kit ready: kit for the forecast, helmet, shoes, number": "Ausrüstung bereit: Kleidung passend zur Vorhersage, Helm, Schuhe, Startnummer",
  "Kit ready: light kit, sunscreen, spare bottle": "Ausrüstung bereit: leichte Kleidung, Sonnencreme, Ersatzflasche",
  "Kit ready: warm layers, gloves, arm warmers": "Ausrüstung bereit: warme Schichten, Handschuhe, Armlinge",
  "Kneeling lunge, tuck the pelvis and shift forward until the front of the hip opens": "Kniender Ausfallschritt, Becken aufrichten und nach vorn schieben, bis sich die Hüftvorderseite öffnet",
  "LONG": "LONG",
  "Last # min": "Letzte # min",
  "Last hard weeks: key sessions and a long ride, then the taper begins": "Letzte harte Wochen: Schlüsseleinheiten und eine lange Fahrt, dann beginnt das Tapering",
  "Last hour": "Letzte Stunde",
  "Last rep should match the first": "Die letzte Wiederholung sollte der ersten entsprechen",
  "Last ride too hard · stay under # W": "Letzte Fahrt zu hart · bleib unter # W",
  "Last ride too hard · stay under # bpm": "Letzte Fahrt zu hart · bleib unter # bpm",
  "Legs": "Beine",
  "Legs should feel snappy, not tired": "Die Beine sollten spritzig sein, nicht müde",
  "Less deep and REM sleep, more time awake than usual": "Weniger Tief- und REM-Schlaf, mehr Wachzeit als üblich",
  "Light": "Leicht",
  "Light strain today": "Geringe Belastung heute",
  "Light week": "Leichte Woche",
  "Like the repeated accelerations of a gravel race": "Wie die wiederholten Beschleunigungen in einem Gravel-Rennen",
  "Little left: rest and sleep early": "Wenig übrig: ausruhen und früh schlafen",
  "Load and fitness": "Last und Fitness",
  "Load ramp": "Lastanstieg",
  "Load ratio": "Lastverhältnis",
  "Load rising fast": "Last steigt schnell",
  "Load well below your recent level": "Last deutlich unter deinem jüngsten Niveau",
  "Long # h #": "Lang # h #",
  "Long and steady: endurance for the season": "Lang und gleichmäßig: Ausdauer für die Saison",
  "Long endurance ride": "Lange Grundlagenfahrt",
  "Long endurance ride moved here from ¶: gusts up to # km/h forecast there, a dry window here (#:#–#:#)": "Lange Grundlagenfahrt von ¶ hierher verschoben: Dort sind Böen bis # km/h vorhergesagt, hier gibt es ein trockenes Fenster (#:#–#:#)",
  "Long endurance ride moved here from ¶: rain (# mm even in the best # h window, # mm over the day) forecast there, a dry window here (#:#–#:#)": "Lange Grundlagenfahrt von ¶ hierher verschoben: Dort ist Regen vorhergesagt (# mm selbst im besten #-h-Fenster, # mm über den Tag), hier gibt es ein trockenes Fenster (#:#–#:#)",
  "Long endurance ride moved to § # µ: gusts up to # km/h forecast on § # µ": "Lange Grundlagenfahrt auf § # µ verschoben: Am § # µ sind Böen bis # km/h vorhergesagt",
  "Long endurance ride moved to § # µ: rain (# mm even in the best # h window, # mm over the day) forecast on § # µ": "Lange Grundlagenfahrt auf § # µ verschoben: Am § # µ ist Regen vorhergesagt (# mm selbst im besten #-h-Fenster, # mm über den Tag)",
  "Long ride": "Lange Fahrt",
  "Long ride by intensity factor # (no power stream for zone detail)": "Lange Fahrt nach Intensitätsfaktor # (kein Leistungsstream für Zonendetails)",
  "Long ride level #": "Lange Fahrt Level #",
  "Long ride moved here to make room for the VO#max intervals on § # µ": "Lange Fahrt hierher verschoben, um Platz für die VO#max-Intervalle am § # µ zu schaffen",
  "Long ride moved here to make room for the low-cadence torque on § # µ": "Lange Fahrt hierher verschoben, um Platz für das Kraft-Training bei niedriger Trittfrequenz am § # µ zu schaffen",
  "Long ride moved here to make room for the sweet spot on § # µ": "Lange Fahrt hierher verschoben, um Platz für den Sweet Spot am § # µ zu schaffen",
  "Long ride moved here to make room for the threshold intervals on § # µ": "Lange Fahrt hierher verschoben, um Platz für die Schwellenintervalle am § # µ zu schaffen",
  "Long ride moved to § # µ to make room for the VO#max intervals": "Lange Fahrt auf § # µ verschoben, um Platz für die VO#max-Intervalle zu schaffen",
  "Long ride moved to § # µ to make room for the low-cadence torque": "Lange Fahrt auf § # µ verschoben, um Platz für das Kraft-Training bei niedriger Trittfrequenz zu schaffen",
  "Long ride moved to § # µ to make room for the sweet spot": "Lange Fahrt auf § # µ verschoben, um Platz für den Sweet Spot zu schaffen",
  "Long ride moved to § # µ to make room for the threshold intervals": "Lange Fahrt auf § # µ verschoben, um Platz für die Schwellenintervalle zu schaffen",
  "Long ride: keep it steady": "Lange Fahrt: Halte es gleichmäßig",
  "Long stance, back knee drops straight down, front foot flat": "Weiter Stand, hinteres Knie senkt sich gerade nach unten, vorderer Fuß flach",
  "Long steady efforts just below threshold build stamina": "Lange, gleichmäßige Belastungen knapp unter der Schwelle bauen Ausdauer auf",
  "Low": "Niedrig",
  "Low-cadence torque": "Kraft bei niedriger Trittfrequenz",
  "Lower back stays on the floor; move the arm and the opposite leg slowly": "Der untere Rücken bleibt am Boden; Arm und gegenüberliegendes Bein langsam bewegen",
  "Lowest overnight heart rate": "Niedrigste Herzfrequenz in der Nacht",
  "Lowest overnight heart rate # bpm (+# vs your # bpm baseline)": "Niedrigste Herzfrequenz in der Nacht # bpm (+# gegenüber deiner Basis von # bpm)",
  "MIX": "MIX",
  "MOB": "MOB",
  "MTB race": "MTB-Rennen",
  "Main set cut by a third": "Hauptteil um ein Drittel gekürzt",
  "Maintain week": "Erhaltungswoche",
  "Maintain week: some fatigue is on board (TSB -#)": "Erhaltungswoche: Etwas Müdigkeit ist da (TSB -#)",
  "Maintain · # h # · # key": "Erhalt · # h # · # Schlüssel",
  "Maintenance: two sets, no progression": "Erhalt: zwei Sätze, keine Steigerung",
  "Make it either truly easy or a structured interval session": "Mach sie entweder wirklich locker oder zu einer strukturierten Intervalleinheit",
  "Mat": "Matte",
  "Mat, band optional": "Matte, Band optional",
  "Medium": "Mittel",
  "Mini-taper": "Mini-Tapering",
  "Mini-taper starts in # day": "Mini-Tapering beginnt in # Tag",
  "Mini-taper starts in # days": "Mini-Tapering beginnt in # Tagen",
  "Missed": "Verpasst",
  "Mobility": "Mobilität",
  "Mobility only this week": "Diese Woche nur Mobilität",
  "Moderate": "Mäßig",
  "Moderate strain today": "Mäßige Belastung heute",
  "Monotony #": "Monotonie #",
  "More on your feet than usual (about # steps a day)": "Mehr auf den Beinen als sonst (etwa # Schritte am Tag)",
  "More sleep supports recovery and adaptation": "Mehr Schlaf unterstützt Erholung und Anpassung",
  "Moved from § # µ": "Verschoben von § # µ",
  "Moved here from today because your readiness was low": "Von heute hierher verschoben, weil deine Bereitschaft niedrig war",
  "Moved here from today to keep your week on track": "Von heute hierher verschoben, damit deine Woche im Plan bleibt",
  "Moved here: holiday on § # µ": "Hierher verschoben: Urlaub am § # µ",
  "Moved here: no time on § # µ": "Hierher verschoben: keine Zeit am § # µ",
  "Moved here: only # min on § # µ": "Hierher verschoben: nur # min am § # µ",
  "Moved · # of # intervals at #% of target": "Verschoben · # von # Intervallen bei #% des Ziels",
  "Moved · # of # min, hard · no power for interval check": "Verschoben · # von # min, hart · keine Leistung für die Intervallprüfung",
  "MyWhoosh": "MyWhoosh",
  "MyWhoosh · # min · # × # min at #% FTP · from the library": "MyWhoosh · # min · # × # min bei #% FTP · aus der Bibliothek",
  "NP # W · avg # W · IF # · VI # · TSS #": "NP # W · Ø # W · IF # · VI # · TSS #",
  "Needs # nights": "Braucht # Nächte",
  "Needs # rides past # kJ with power in # days (# so far)": "Braucht # Fahrten über # kJ mit Leistung in # Tagen (bisher #)",
  "Needs about # weeks": "Braucht etwa # Wochen",
  "Neutral": "Neutral",
  "New best effort on § # µ: FTP raised from # to # W right away": "Neue Bestleistung am § # µ: FTP sofort von # auf # W angehoben",
  "No # h ride": "Keine #-h-Fahrt",
  "No A or B race planned: the next # weeks follow your build and recovery rhythm (#+#)": "Kein A- oder B-Rennen geplant: Die nächsten # Wochen folgen deinem Aufbau- und Erholungsrhythmus (#+#)",
  "No VO#max intervals (short) ridden on § # µ or the day after": "Keine VO#max-Intervalle (kurz) am § # µ oder am Tag danach gefahren",
  "No VO#max intervals ridden on § # µ or the day after": "Keine VO#max-Intervalle am § # µ oder am Tag danach gefahren",
  "No core": "Kein Core",
  "No data": "Keine Daten",
  "No dry day nearby fits without stacking hard days": "Kein trockener Tag in der Nähe passt, ohne harte Tage zu stapeln",
  "No effort at target power found": "Keine Belastung bei Zielleistung gefunden",
  "No food needed": "Kein Essen nötig",
  "No forecast yet (# days ahead): in hot or humid weather add about # ml an hour": "Noch keine Vorhersage (# Tage voraus): Bei heißem oder schwülem Wetter nimm etwa # ml pro Stunde mehr",
  "No key session": "Keine Schlüsseleinheit",
  "No long": "Keine lange",
  "No low-cadence torque ridden on § # µ or the day after": "Kein Kraft-Training bei niedriger Trittfrequenz am § # µ oder am Tag danach gefahren",
  "No quality session; no long ride of # h or more; no core or strength session": "Keine Qualitätseinheit; keine lange Fahrt von # h oder mehr; keine Core- oder Krafteinheit",
  "No racing with fever or chest symptoms: skip ¤": "Kein Rennen mit Fieber oder Brustsymptomen: Lass ¤ aus",
  "No recent HRV readings (the last one is from § # µ)": "Keine aktuellen HRV-Messungen (die letzte ist vom § # µ)",
  "No recent health data": "Keine aktuellen Gesundheitsdaten",
  "No ride on § # µ or the day after": "Keine Fahrt am § # µ oder am Tag danach",
  "No room left for the Low-cadence torque without stacking hard days": "Kein Platz mehr für das Kraft-Training bei niedriger Trittfrequenz, ohne harte Tage zu stapeln",
  "No room left for the Sweet spot without stacking hard days": "Kein Platz mehr für den Sweet Spot, ohne harte Tage zu stapeln",
  "No room left for the Threshold intervals and Sweet spot without stacking hard days": "Kein Platz mehr für die Schwellenintervalle und den Sweet Spot, ohne harte Tage zu stapeln",
  "No room left for the Threshold intervals and VO#max intervals and Sweet spot without stacking hard days": "Kein Platz mehr für die Schwellenintervalle, VO#max-Intervalle und den Sweet Spot, ohne harte Tage zu stapeln",
  "No room left for the Threshold intervals and VO#max intervals without stacking hard days": "Kein Platz mehr für die Schwellenintervalle und VO#max-Intervalle, ohne harte Tage zu stapeln",
  "No room left for the Threshold intervals without stacking hard days": "Kein Platz mehr für die Schwellenintervalle, ohne harte Tage zu stapeln",
  "No room left for the VO#max intervals and Sweet spot without stacking hard days": "Kein Platz mehr für die VO#max-Intervalle und den Sweet Spot, ohne harte Tage zu stapeln",
  "No room left for the VO#max intervals without stacking hard days": "Kein Platz mehr für die VO#max-Intervalle, ohne harte Tage zu stapeln",
  "No sleep debt this week": "Keine Schlafschuld diese Woche",
  "# of the last # nights reached your need": "# von deinen letzten # Nächten erreichten deinen Bedarf",
  "Sleep debt peaked at # h in the last # days": "Die Schlafschuld lag in den letzten {#2} Tagen höchstens bei {#1} h",
  "No sleep debt in the last # days": "Keine Schlafschuld in den letzten # Tagen",
  "Deep + REM averaged #% over the last # nights": "Tief- + REM-Schlaf lag in den letzten {#2} Nächten im Schnitt bei {#1}%",
  "# of the last # nights had under # min awake": "# von den letzten # Nächten hatten unter # min Wachzeit",
  "Bed and wake times varied by about # min over the last # nights": "Zubettgeh- und Aufwachzeiten schwankten in den letzten {#2} Nächten um etwa {#1} min",
  "You trained on # of the last # days": "An # der letzten # Tage hast du trainiert",
  "Steps were above your usual on # of the last # days": "An # der letzten # Tage lagen deine Schritte über dem Üblichen",
  "Daytime HRV was below your usual on # of the last # days": "An # der letzten # Tage lag deine HRV tagsüber unter dem Üblichen",
  "Daytime heart rate was above your usual on # of the last # days": "An # der letzten # Tage lag deine Herzfrequenz tagsüber über dem Üblichen",
  "Recovery averaged # over the last # days": "Die Erholung lag in den letzten {#2} Tagen im Schnitt bei {#1}",
  "Each waking hour costs # points": "Jede Wachstunde kostet # Punkte",
  "Strain took # points a day on average over the last # days": "Die Belastung hat in den letzten {#2} Tagen im Schnitt {#1} Punkte pro Tag gekostet",
  "Stress took # points a day on average over the last # days": "Der Stress hat in den letzten {#2} Tagen im Schnitt {#1} Punkte pro Tag gekostet",
  "Asleep": "Geschlafen",
  "Target range today": "Zielbereich heute",
  "Your need": "Dein Bedarf",
  "Your usual": "Dein Normalwert",
  "Awake": "Wach",
  "Bed": "Zubettgehen",
  "Wake": "Aufwachen",
  "Steps": "Schritte",
  "No sleep recorded for last night": "Für letzte Nacht ist kein Schlaf aufgezeichnet",
  "No surges; ease off on climbs instead of pushing into tempo": "Keine Antritte; nimm an Anstiegen raus, statt ins Tempo zu drücken",
  "No sustained effort at target found (looked for # min at about # W)": "Keine anhaltende Belastung am Ziel gefunden (gesucht: # min bei etwa # W)",
  "No sweet spot (short) ridden on § # µ or the day after": "Kein Sweet Spot (kurz) am § # µ oder am Tag danach gefahren",
  "No sweet spot ridden on § # µ or the day after": "Kein Sweet Spot am § # µ oder am Tag danach gefahren",
  "No threshold intervals (short) ridden on § # µ or the day after": "Keine Schwellenintervalle (kurz) am § # µ oder am Tag danach gefahren",
  "No threshold intervals ridden on § # µ or the day after": "Keine Schwellenintervalle am § # µ oder am Tag danach gefahren",
  "No threshold session on § # µ": "Keine Schwelleneinheit am § # µ",
  "No time today: rest day": "Heute keine Zeit: Ruhetag",
  "No training (commuting is fine)": "Kein Training (Radpendeln ist in Ordnung)",
  "No training recorded today": "Heute kein Training aufgezeichnet",
  "No training with fever or chest symptoms": "Kein Training mit Fieber oder Brustsymptomen",
  "Normal for a single night (#–# ms)": "Normal für eine einzelne Nacht (#–# ms)",
  "Normal for a single reading (#–# ms)": "Normal für eine einzelne Messung (#–# ms)",
  "Normal training week: the race adds a mini-taper in its last days": "Normale Trainingswoche: Das Rennen bringt in den letzten Tagen ein Mini-Tapering mit",
  "Normal, carb-rich meals; no loading needed": "Normale, kohlenhydratreiche Mahlzeiten; kein Carboloading nötig",
  "Note: Breathing rate # /min (+# vs your # /min baseline; not enough on its own to change today's plan)": "Hinweis: Atemfrequenz # /min (+# gegenüber deiner Basis von # /min; allein nicht genug, um den heutigen Plan zu ändern)",
  "Note: Sleep quality #% deep + REM (less deep and REM sleep and more time awake than usual; not enough on its own to change today's plan)": "Hinweis: Schlafqualität #% Tief- + REM-Schlaf (weniger Tief- und REM-Schlaf und mehr Wachzeit als üblich; allein nicht genug, um den heutigen Plan zu ändern)",
  "Note: Wrist temperature +# °C (warmer than your usual nights; not enough on its own to change today's plan)": "Hinweis: Handgelenktemperatur +# °C (wärmer als in deinen üblichen Nächten; allein nicht genug, um den heutigen Plan zu ändern)",
  "OPEN": "OPEN",
  "Off": "Aus",
  "On a smart trainer a ramp test works too (FTP = #% of your best minute); do either one fresh, after an easy day": "Auf einem Smarttrainer funktioniert auch ein Stufentest (FTP = #% deiner besten Minute); mach beide ausgeruht, nach einem lockeren Tag",
  "One core session doesn't fit this week with # h between them": "Eine Core-Einheit passt diese Woche nicht mit # h Abstand dazwischen",
  "One core session fewer this week: no core around the race": "Eine Core-Einheit weniger diese Woche: kein Core rund ums Rennen",
  "One foot on the floor, hips level; the lifted leg stays straight": "Ein Fuß auf dem Boden, Hüfte waagerecht; das angehobene Bein bleibt gestreckt",
  "One gravel session a week, and # × # min sweet spot in the last hour of the long ride": "Eine Gravel-Einheit pro Woche und # × # min Sweet Spot in der letzten Stunde der langen Fahrt",
  "One night counts less than the week": "Eine Nacht zählt weniger als die Woche",
  "One reading counts less than the week": "Eine Messung zählt weniger als die Woche",
  "One-arm row": "Einarmiges Rudern",
  "Only # min today: skip the ride": "Heute nur # min: Lass die Fahrt aus",
  "Only if you feel fine and your HRV is back in its normal range that morning": "Nur, wenn du dich gut fühlst und deine HRV an dem Morgen wieder im Normalbereich liegt",
  "Only if you wake up fresh": "Nur, wenn du frisch aufwachst",
  "Open book": "Open Book",
  "Opener moved here: no time on ¶": "Öffner hierher verschoben: keine Zeit am ¶",
  "Opener moved to § # µ (no time on § # µ)": "Öffner auf § # µ verschoben (keine Zeit am § # µ)",
  "Openers keep your legs sharp for the race": "Öffner halten deine Beine fürs Rennen spritzig",
  "Optional: skip it if legs are heavy": "Optional: Lass sie aus, wenn die Beine schwer sind",
  "Outdoors if possible": "Wenn möglich draußen",
  "Overall #–# W (IF #–#), heart rate as a check": "Insgesamt #–# W (IF #–#), Herzfrequenz zur Kontrolle",
  "Overall #–# bpm, by heart rate and feel": "Insgesamt #–# bpm, nach Herzfrequenz und Gefühl",
  "Overnight HRV": "HRV in der Nacht",
  "Overnight HRV # ms (below normal)": "HRV in der Nacht # ms (unter normal)",
  "Overnight HRV # ms (far below normal)": "HRV in der Nacht # ms (weit unter normal)",
  "Overnight HRV, #-day average": "HRV in der Nacht, #-Tage-Schnitt",
  "Overnight HRV, #-day average # ms (your normal range is #–# ms)": "HRV in der Nacht, #-Tage-Schnitt # ms (dein Normalbereich ist #–# ms)",
  "Overnight HRV, #-day average # ms (your normal range is #–# ms); Overnight HRV # ms (below normal)": "HRV in der Nacht, #-Tage-Schnitt # ms (dein Normalbereich ist #–# ms); HRV in der Nacht # ms (unter normal)",
  "Overnight HRV, #-day average # ms (your normal range is #–# ms); Overnight HRV # ms (far below normal)": "HRV in der Nacht, #-Tage-Schnitt # ms (dein Normalbereich ist #–# ms); HRV in der Nacht # ms (weit unter normal)",
  "Overreaching": "Überlastung",
  "PRE": "PRE",
  "Partly done": "Teilweise erledigt",
  "Run instead of the planned ride: counted as an easy day (# of # min).": "Statt der geplanten Fahrt gelaufen: zählt als lockerer Tag (# von # min).",
  "Run instead of the planned ride (key session): key work not done, counted as a partly done day (# of # min).": "Statt der geplanten Fahrt gelaufen (Schlüsseleinheit): Schlüsselarbeit nicht gemacht, zählt als teilweise erledigter Tag (# von # min).",
  "Run instead of the planned ride: # of # min": "Statt der geplanten Fahrt gelaufen: # von # min",
  "Run instead of the planned ride (key): # of # min": "Statt der geplanten Fahrt gelaufen (Schlüssel): # von # min",
  "Ride instead of the planned run: counted as an easy day (# of # min).": "Statt des geplanten Laufs gefahren: zählt als lockerer Tag (# von # min).",
  "Ride instead of the planned run (key session): key work not done, counted as a partly done day (# of # min).": "Statt des geplanten Laufs gefahren (Schlüsseleinheit): Schlüsselarbeit nicht gemacht, zählt als teilweise erledigter Tag (# von # min).",
  "Ride instead of the planned run: # of # min": "Statt des geplanten Laufs gefahren: # von # min",
  "Ride instead of the planned run (key): # of # min": "Statt des geplanten Laufs gefahren (Schlüssel): # von # min",
  "Past weeks": "Vergangene Wochen",
  "Peak": "Spitze",
  "Peak week": "Spitzenwoche",
  "Peak week: race-like quality for ¤ (long rides and sweet spot / threshold durability) at a steady load (about +# fitness point)": "Spitzenwoche: wettkampfnahe Qualität für ¤ (lange Fahrten und Ausdauer bei Sweet Spot / Schwelle) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "Peak week: race-like quality for ¤ (long rides and sweet spot / threshold durability) at a steady load (about +# fitness point); no extra recovery week after # build weeks, because the taper starting § # µ does that job": "Spitzenwoche: wettkampfnahe Qualität für ¤ (lange Fahrten und Ausdauer bei Sweet Spot / Schwelle) bei gleichbleibender Last (etwa +# Fitnesspunkt); keine zusätzliche Erholungswoche nach # Aufbauwochen, weil das Tapering ab § # µ diese Aufgabe übernimmt",
  "Peak week: race-like quality for ¤ (threshold and VO#max for the punchy climbs) at a steady load (about +# fitness point)": "Spitzenwoche: wettkampfnahe Qualität für ¤ (Schwelle und VO#max für die knackigen Anstiege) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "Peak week: race-like quality for ¤ (threshold and VO#max for the punchy climbs) at a steady load (about +# fitness point); no extra recovery week after # build weeks, because the taper starting § # µ does that job": "Spitzenwoche: wettkampfnahe Qualität für ¤ (Schwelle und VO#max für die knackigen Anstiege) bei gleichbleibender Last (etwa +# Fitnesspunkt); keine zusätzliche Erholungswoche nach # Aufbauwochen, weil das Tapering ab § # µ diese Aufgabe übernimmt",
  "Peak week: race-like quality for ¤ (threshold and VO#max) at a steady load (about +# fitness point)": "Spitzenwoche: wettkampfnahe Qualität für ¤ (Schwelle und VO#max) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "Peak week: race-like quality for ¤ (threshold and VO#max) at a steady load (about +# fitness point); no extra recovery week after # build weeks, because the taper starting § # µ does that job": "Spitzenwoche: wettkampfnahe Qualität für ¤ (Schwelle und VO#max) bei gleichbleibender Last (etwa +# Fitnesspunkt); keine zusätzliche Erholungswoche nach # Aufbauwochen, weil das Tapering ab § # µ diese Aufgabe übernimmt",
  "Peak week: race-like quality for ¤ (threshold and VO#max, by heart rate) at a steady load (about +# fitness point)": "Spitzenwoche: wettkampfnahe Qualität für ¤ (Schwelle und VO#max, nach Herzfrequenz) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "Peak week: race-like quality for ¤ (threshold and VO#max, by heart rate) at a steady load (about +# fitness point); no extra recovery week after # build weeks, because the taper starting § # µ does that job": "Spitzenwoche: wettkampfnahe Qualität für ¤ (Schwelle und VO#max, nach Herzfrequenz) bei gleichbleibender Last (etwa +# Fitnesspunkt); keine zusätzliche Erholungswoche nach # Aufbauwochen, weil das Tapering ab § # µ diese Aufgabe übernimmt",
  "Peak · # days · § # µ": "Spitze · # Tage · § # µ",
  "Peak · # h # · # key": "Spitze · # h # · # Schlüssel",
  "Peak · # h · # key": "Spitze · # h · # Schlüssel",
  "Peak · # weeks · § # µ": "Spitze · # Wochen · § # µ",
  "Performance": "Leistung",
  "Plan an easy day after": "Plane danach einen lockeren Tag",
  "Plan: # %": "Plan: # %",
  "Plank": "Plank",
  "Planned endurance (# min, easy), but #% of the ride was above # W, over the easy cap of # W": "Geplant war Grundlage (# min, locker), aber #% der Fahrt lagen über # W, über der Obergrenze von # W für lockere Fahrten",
  "Planned endurance (# min, easy), but the average heart rate was # bpm while easy rides stay below # bpm": "Geplant war Grundlage (# min, locker), aber die Herzfrequenz lag im Schnitt bei # bpm, während lockere Fahrten unter # bpm bleiben",
  "Planned endurance (# min, easy), but the intensity factor was # while easy rides stay below #": "Geplant war Grundlage (# min, locker), aber der Intensitätsfaktor lag bei #, während lockere Fahrten unter # bleiben",
  "Planned long endurance ride (# min, easy), but the intensity factor was # while easy rides stay below #": "Geplant war eine lange Grundlagenfahrt (# min, locker), aber der Intensitätsfaktor lag bei #, während lockere Fahrten unter # bleiben",
  "Planned recovery spin (# min, easy), but the intensity factor was # while easy rides stay below #": "Geplant war lockeres Ausrollen (# min, locker), aber der Intensitätsfaktor lag bei #, während lockere Fahrten unter # bleiben",
  "Plenty of energy left for today": "Heute ist noch reichlich Energie übrig",
  "Polarised": "Polarisiert",
  "Polarised style: the key sessions are VO#max and threshold, every other ride stays strictly in Z#–Z# (no sweet spot or tempo)": "Polarisierter Stil: Die Schlüsseleinheiten sind VO#max und Schwelle, jede andere Fahrt bleibt strikt in Z#–Z# (kein Sweet Spot, kein Tempo)",
  "Poor": "Schlecht",
  "Poor: # h of your # h need": "Schlecht: # h von deinem Bedarf von # h",
  "Poor: # h of your # h need (more after yesterday's training)": "Schlecht: # h von deinem Bedarf von # h (nach dem gestrigen Training mehr)",
  "Post-race recovery": "Erholung nach dem Rennen",
  "Power #–# W": "Leistung #–# W",
  "Power < # W": "Leistung < # W",
  "Pre-race opener": "Öffner vor dem Rennen",
  "Prioritise sleep": "Schlaf priorisieren",
  "Productive": "Produktiv",
  "Productive build, but too much grey-zone riding (#% in Z#); # hard sessions is too many to absorb; days too similar: vary hard and easy days": "Produktiver Aufbau, aber zu viel Fahren in der grauen Zone (#% in Z#); # harte Einheiten sind zu viel zum Verarbeiten; Tage zu ähnlich: Wechsle harte und lockere Tage ab",
  "Productive build, but too much grey-zone riding (#% in Z#); # hard sessions is too many to absorb; no core or strength session": "Produktiver Aufbau, aber zu viel Fahren in der grauen Zone (#% in Z#); # harte Einheiten sind zu viel zum Verarbeiten; keine Core- oder Krafteinheit",
  "Productive build, but too much grey-zone riding (#% in Z#); # hard sessions is too many to absorb; no long ride of # h or more": "Produktiver Aufbau, aber zu viel Fahren in der grauen Zone (#% in Z#); # harte Einheiten sind zu viel zum Verarbeiten; keine lange Fahrt von # h oder mehr",
  "Productive build, but too much grey-zone riding (#% in Z#); HRV well below your normal range: recovery is lagging behind the load; no core or strength session": "Produktiver Aufbau, aber zu viel Fahren in der grauen Zone (#% in Z#); HRV deutlich unter deinem Normalbereich: Die Erholung hinkt der Last hinterher; keine Core- oder Krafteinheit",
  "No A or ‡ race planned: the next # weeks follow your build and recovery rhythm (#+#)": "Kein A- oder B-Rennen geplant: Die nächsten # Wochen folgen deinem Aufbau- und Erholungsrhythmus (#+#)",
  "Planned endurance (# min, easy), but the intensity was # while easy rides stay below #": "Geplant war Grundlage (# min, locker), aber die Intensität lag bei #, während lockere Fahrten unter # bleiben",
  "Planned long endurance ride (# min, easy), but the intensity was # while easy rides stay below #": "Geplant war eine lange Grundlagenfahrt (# min, locker), aber die Intensität lag bei #, während lockere Fahrten unter # bleiben",
  "Productive build, but too much grey-zone riding (#% in Z#)": "Produktiver Aufbau, aber zu viel Fahren in der grauen Zone (#% in Z#)",
  "load rising quickly against the last # weeks": "Last steigt schnell gegenüber den letzten # Wochen",
  "no core or strength session": "keine Core- oder Krafteinheit",
  "no long ride of # h or more": "keine lange Fahrt von # h oder mehr",
  "no quality session": "keine Qualitätseinheit",
  "days too similar: vary hard and easy days": "Tage zu ähnlich: Wechsle harte und lockere Tage ab",
  "short sleep (# h a night)": "kurzer Schlaf (# h pro Nacht)",
  "Progressive: step # of #": "Schrittweise: Stufe # von #",
  "Pull the elbow to the hip, keep the torso still, squeeze the shoulder blade": "Ellbogen zur Hüfte ziehen, Oberkörper ruhig halten, Schulterblatt zusammenziehen",
  "Push through the whole front foot; do not push off the back leg": "Über den ganzen vorderen Fuß drücken; nicht mit dem hinteren Bein abstoßen",
  "Push-up": "Liegestütz",
  "RACE": "RACE",
  "REC": "REC",
  "REST": "REST",
  "Race": "Rennen",
  "Race day": "Renntag",
  "Race day today": "Heute Renntag",
  "Race day · ¤": "Renntag · ¤",
  "Race day: openers are done": "Renntag: Die Öffner sind erledigt",
  "Race day: use only what you have practised on long training rides": "Renntag: Nutze nur, was du auf langen Trainingsfahrten geübt hast",
  "Race day: warm up well and start controlled": "Renntag: Wärm dich gut auf und starte kontrolliert",
  "Race day: ¤": "Renntag: ¤",
  "Race focus for ¤: in the last hour, # × # min at sweet spot (#–# W) to train durability on tired legs; eat and drink as planned for race day (#–# g carbs per hour)": "Rennfokus für ¤: in der letzten Stunde # × # min im Sweet Spot (#–# W), um Ausdauer auf müden Beinen zu trainieren; iss und trink wie für den Renntag geplant (#–# g Kohlenhydrate pro Stunde)",
  "Race in # days": "Rennen in # Tagen",
  "Race simulation for ¤: in the last hour, # × # min at sweet spot (#–# W) to train durability on tired legs; eat and drink as planned for race day (#–# g carbs per hour)": "Rennsimulation für ¤: in der letzten Stunde # × # min im Sweet Spot (#–# W), um Ausdauer auf müden Beinen zu trainieren; iss und trink wie für den Renntag geplant (#–# g Kohlenhydrate pro Stunde)",
  "Race tomorrow": "Rennen morgen",
  "Race week": "Rennwoche",
  "Race week · # day · § # µ": "Rennwoche · # Tag · § # µ",
  "Race week · # days · § # µ": "Rennwoche · # Tage · § # µ",
  "Race week: ¤ on ¶": "Rennwoche: ¤ am ¶",
  "Race · ¤": "Rennen · ¤",
  "Race · ¤…": "Rennen · ¤…",
  "Race-like surges and torque build fatigue resistance for gravel": "Rennähnliche Antritte und Kraft bei niedriger Trittfrequenz bauen Ermüdungsresistenz für Gravel auf",
  "Races more than # weeks out are not shown yet": "Rennen, die mehr als # Wochen entfernt sind, werden noch nicht angezeigt",
  "Races, power and the full training picture": "Rennen, Leistung und das gesamte Trainingsbild",
  "Ramp too steep": "Anstieg zu steil",
  "Re-entry after being ill: easy days first, intervals once you are back": "Wiedereinstieg nach der Krankheit: zuerst lockere Tage, Intervalle, sobald du wieder da bist",
  "Re-entry after your #-day break: one key session, the build continues the week after": "Wiedereinstieg nach deiner #-tägigen Pause: eine Schlüsseleinheit, der Aufbau geht in der Woche danach weiter",
  "Re-entry week": "Wiedereinstiegswoche",
  "Re-entry week after your #-day break (holiday, # µ–# µ): hold the load at about your current fitness with one key session": "Wiedereinstiegswoche nach deiner #-tägigen Pause (Urlaub, # µ–# µ): Halte die Last etwa auf deinem aktuellen Fitnessniveau, mit einer Schlüsseleinheit",
  "Re-entry week after your #-day break (ill, # µ–# µ): hold the load at about your current fitness with one key session": "Wiedereinstiegswoche nach deiner #-tägigen Pause (krank, # µ–# µ): Halte die Last etwa auf deinem aktuellen Fitnessniveau, mit einer Schlüsseleinheit",
  "Re-entry · # h # · # key": "Wiedereinstieg · # h # · # Schlüssel",
  "Re-entry · # h · # key": "Wiedereinstieg · # h · # Schlüssel",
  "Reach long through the arm and the leg; keep the hips square": "Arm und Bein lang ausstrecken; Hüfte gerade halten",
  "Readiness": "Bereitschaft",
  "Readiness is low, so we move the threshold intervals to § # µ": "Die Bereitschaft ist niedrig, deshalb verschieben wir die Schwellenintervalle auf § # µ",
  "Readiness is low: good that today is easy": "Die Bereitschaft ist niedrig: gut, dass heute locker ist",
  "Readiness is not available yet: only # days of HRV so far, about # are needed for your personal normal range": "Die Bereitschaft ist noch nicht verfügbar: bisher nur # Tage HRV, etwa # werden für deinen persönlichen Normalbereich gebraucht",
  "Readiness is reduced: do the session, but cut the main set by a third and stop if power fades or heart rate runs unusually high": "Die Bereitschaft ist reduziert: Mach die Einheit, kürze aber den Hauptteil um ein Drittel und brich ab, wenn die Leistung nachlässt oder die Herzfrequenz ungewöhnlich hoch läuft",
  "Readiness is reduced: do the session, but cut the main set by a third and stop if the effort feels much harder than usual or heart rate runs unusually high": "Die Bereitschaft ist reduziert: Mach die Einheit, kürze aber den Hauptteil um ein Drittel und brich ab, wenn sich die Anstrengung deutlich härter anfühlt als sonst oder die Herzfrequenz ungewöhnlich hoch läuft",
  "Readiness is reduced: keep it very easy (Z#) and cut it short if your legs feel heavy": "Die Bereitschaft ist reduziert: Halte es sehr locker (Z#) und kürze ab, wenn sich die Beine schwer anfühlen",
  "Readiness is uncertain today: daytime HRV spot samples only, which are noisy; latest data is from yesterday": "Die Bereitschaft ist heute unsicher: nur HRV-Stichproben tagsüber, die verrauscht sind; die neuesten Daten sind von gestern",
  "Readiness is uncertain today: daytime HRV spot samples only, which are noisy; your HRV readings vary a lot from day to day": "Die Bereitschaft ist heute unsicher: nur HRV-Stichproben tagsüber, die verrauscht sind; deine HRV-Messungen schwanken von Tag zu Tag stark",
  "Readiness is uncertain today: only # HRV readings this week; daytime HRV spot samples only, which are noisy": "Die Bereitschaft ist heute unsicher: nur # HRV-Messungen diese Woche; nur HRV-Stichproben tagsüber, die verrauscht sind",
  "Readiness is uncertain today: only # HRV readings this week; daytime HRV spot samples only, which are noisy; latest data is from yesterday": "Die Bereitschaft ist heute unsicher: nur # HRV-Messungen diese Woche; nur HRV-Stichproben tagsüber, die verrauscht sind; die neuesten Daten sind von gestern",
  "Readiness is uncertain today: your normal range rests on only # days; latest data is from yesterday": "Die Bereitschaft ist heute unsicher: Dein Normalbereich beruht auf nur # Tagen; die neuesten Daten sind von gestern",
  "Readiness is uncertain today: your normal range rests on only # days; no HRV reading for last night": "Die Bereitschaft ist heute unsicher: Dein Normalbereich beruht auf nur # Tagen; keine HRV-Messung für letzte Nacht",
  "Readiness looks low, but the evidence is weak (your normal range rests on only # days; latest data is from yesterday): do the session, but cut the main set by a third and stop if power fades or heart rate runs unusually high": "Die Bereitschaft wirkt niedrig, aber die Datenlage ist schwach (dein Normalbereich beruht auf nur # Tagen; die neuesten Daten sind von gestern): Mach die Einheit, kürze aber den Hauptteil um ein Drittel und brich ab, wenn die Leistung nachlässt oder die Herzfrequenz ungewöhnlich hoch läuft",
  "Readiness looks reduced, but the evidence is weak (your normal range rests on only # days; no HRV reading for last night), so the plan stays as it is": "Die Bereitschaft wirkt reduziert, aber die Datenlage ist schwach (dein Normalbereich beruht auf nur # Tagen; keine HRV-Messung für letzte Nacht), deshalb bleibt der Plan, wie er ist",
  "Readiness needs recent Apple Health data (HRV, resting heart rate, sleep)": "Die Bereitschaft braucht aktuelle Apple-Health-Daten (HRV, Ruhepuls, Schlaf)",
  "Readiness, illness, the weather and FTP tests only change a week when it comes": "Bereitschaft, Krankheit, Wetter und FTP-Tests ändern eine Woche erst, wenn sie ansteht",
  "Ready": "Bereit",
  "Ready to train": "Bereit zum Training",
  "Rebuild from there": "Von dort aus wieder aufbauen",
  "Recent rides": "Letzte Fahrten",
  "Recover": "Erholen",
  "Recover fully; every rep as strong as the first": "Erhol dich vollständig; jede Wiederholung so stark wie die erste",
  "Recovery": "Erholung",
  "Recovery after last ¶'s race (easy day # of #): no intervals": "Erholung nach dem Rennen vom letzten ¶ (lockerer Tag # von #): keine Intervalle",
  "Recovery after ¶'s race (easy day # of #): no intervals": "Erholung nach dem Rennen am ¶ (lockerer Tag # von #): keine Intervalle",
  "Recovery first": "Erst erholen",
  "Recovery signals are down": "Die Erholungswerte sind niedrig",
  "Recovery spin": "Lockeres Ausrollen",
  "Recovery trends slipping": "Erholungstrends rutschen ab",
  "Recovery week": "Erholungswoche",
  "Recovery week after ¤ (last ¶): # easy days first (expected race load ≈ # TSS against fitness #), no intervals until your legs have recovered": "Erholungswoche nach ¤ (letzten ¶): zuerst # lockere Tage (erwartete Rennlast ≈ # TSS bei Fitness #), keine Intervalle, bis sich deine Beine erholt haben",
  "Recovery week after ¤ (¶): # easy days first (expected race load ≈ # TSS against fitness #), no intervals until your legs have recovered": "Erholungswoche nach ¤ (¶): zuerst # lockere Tage (erwartete Rennlast ≈ # TSS bei Fitness #), keine Intervalle, bis sich deine Beine erholt haben",
  "Recovery week: # build weeks in a row: time to absorb the work (#+# rhythm: fitness # and no drop in readiness or RPE through week # of # of the last # build blocks)": "Erholungswoche: # Aufbauwochen in Folge: Zeit, die Arbeit zu verarbeiten (#+#-Rhythmus: Fitness # und kein Abfall bei Bereitschaft oder RPE bis Woche # in # der letzten # Aufbaublöcke)",
  "Recovery week: # build weeks in a row: time to absorb the work (#+# rhythm: only # of the last # build blocks showed a drop in week #)": "Erholungswoche: # Aufbauwochen in Folge: Zeit, die Arbeit zu verarbeiten (#+#-Rhythmus: nur # der letzten # Aufbaublöcke zeigten in Woche # einen Abfall)",
  "Recovery week: # build weeks in a row: time to absorb the work (#+# rhythm: set in your settings), last week's load spiked (ACWR #)": "Erholungswoche: # Aufbauwochen in Folge: Zeit, die Arbeit zu verarbeiten (#+#-Rhythmus: in deinen Einstellungen festgelegt), die Last der Vorwoche ist stark gestiegen (ACWR #)",
  "Recovery week: # build weeks in a row: time to absorb the work (#+# rhythm: the default until there are two build blocks with readiness or RPE data)": "Erholungswoche: # Aufbauwochen in Folge: Zeit, die Arbeit zu verarbeiten (#+#-Rhythmus: der Standard, bis es zwei Aufbaublöcke mit Bereitschafts- oder RPE-Daten gibt)",
  "Recovery week: # build weeks in a row: time to absorb the work (#+# rhythm: your readiness and RPE held through week # of the last # build blocks)": "Erholungswoche: # Aufbauwochen in Folge: Zeit, die Arbeit zu verarbeiten (#+#-Rhythmus: deine Bereitschaft und dein RPE hielten bis Woche # der letzten # Aufbaublöcke)",
  "Recovery week: last week's load spiked (ACWR #)": "Erholungswoche: Die Last der Vorwoche ist stark gestiegen (ACWR #)",
  "Recovery · # h # · # key": "Erholung · # h # · # Schlüssel",
  "Recovery · # h · # key": "Erholung · # h · # Schlüssel",
  "Recovery · # min · # key": "Erholung · # min · # Schlüssel",
  "Recovery · ¤": "Erholung · ¤",
  "Regular bed and wake times this week": "Regelmäßige Schlaf- und Aufwachzeiten diese Woche",
  "Reliable: # hard efforts in the last # weeks, the latest # days ago": "Verlässlich: # harte Belastungen in den letzten # Wochen, die letzte vor # Tagen",
  "Rest completely until you feel well again, then ease back in": "Ruh dich vollständig aus, bis du dich wieder gut fühlst, und steig dann langsam wieder ein",
  "Rest day": "Ruhetag",
  "Rest day after last ¶'s race": "Ruhetag nach dem Rennen vom letzten ¶",
  "Rest day after the race": "Ruhetag nach dem Rennen",
  "Rest day after ¶'s race": "Ruhetag nach dem Rennen am ¶",
  "Rest day before the race": "Ruhetag vor dem Rennen",
  "Rest day: let the training sink in": "Ruhetag: Lass das Training wirken",
  "Rest day: the race comes first": "Ruhetag: Das Rennen geht vor",
  "Rest suits today": "Heute passt Ruhe",
  "Rest until you feel well": "Ruh dich aus, bis du dich gut fühlst",
  "Rest: you said you're sick": "Ruhe: Du hast gesagt, du bist krank",
  "Resting HR": "Ruhepuls",
  "Resting HR is steady at # bpm, a little above your usual range of #–# bpm, but not a clear change yet": "Der Ruhepuls ist stabil bei # bpm, etwas über deinem üblichen Bereich von #–# bpm, aber noch keine klare Veränderung",
  "Resting HR is steady at # bpm, a little below your usual range of #–# bpm, but not a clear change yet": "Der Ruhepuls ist stabil bei # bpm, etwas unter deinem üblichen Bereich von #–# bpm, aber noch keine klare Veränderung",
  "Resting HR is steady at # bpm, inside your usual range of #–# bpm": "Der Ruhepuls ist stabil bei # bpm, innerhalb deines üblichen Bereichs von #–# bpm",
  "Resting heart rate": "Ruhepuls",
  "Resting heart rate # bpm (+# vs your # bpm baseline)": "Ruhepuls # bpm (+# gegenüber deiner Basis von # bpm)",
  "Resting heart rate # bpm (+# vs your # bpm baseline); Sleep last night # h # (#-day average # h #)": "Ruhepuls # bpm (+# gegenüber deiner Basis von # bpm); Schlaf letzte Nacht # h # (#-Tage-Schnitt # h #)",
  "Resting heart rate and Sleep are off": "Ruhepuls und Schlaf weichen ab",
  "Resting heart rate is up": "Der Ruhepuls ist gestiegen",
  "Ride": "Fahrt",
  "Ride it indoors instead: # h # indoors, steady Z# (about # TSS), or pick a dry window if one opens up": "Fahr stattdessen drinnen: # h # drinnen, gleichmäßig Z# (ca. # TSS), oder nutze ein trockenes Fenster, falls sich eines öffnet",
  "Ride steady: endurance day": "Fahr gleichmäßig: Grundlagentag",
  "Rings": "Ringe",
  "Round and arch the spine slowly with the breath, moving through the whole spine": "Wirbelsäule im Atemrhythmus langsam runden und strecken, durch die gesamte Wirbelsäule",
  "Run at least two of the endurance days (same heart-rate zones; your running threshold HR is usually #–# bpm higher than on the bike)": "Laufe mindestens zwei der Grundlagentage (gleiche Herzfrequenzzonen; deine Schwellen-HF beim Laufen liegt meist #–# bpm höher als auf dem Rad)",
  "Running low: keep the rest of the day easy": "Es wird knapp: Halte den Rest des Tages locker",
  "SST": "SST",
  "STR": "STR",
  "Same as your usual # bpm": "Wie dein üblicher Wert von # bpm",
  "Same targets as last time (# of # intervals on § # µ)": "Dieselben Ziele wie beim letzten Mal (# von # Intervallen am § # µ)",
  "Same targets as last time (partly done on § # µ)": "Dieselben Ziele wie beim letzten Mal (teilweise erledigt am § # µ)",
  "Same targets as last time (too easy on § # µ)": "Dieselben Ziele wie beim letzten Mal (zu locker am § # µ)",
  "Season and races": "Saison und Rennen",
  "Season: **Base**, # weeks to ¤ (‡ race, § # µ)": "Saison: **Grundlage**, # Wochen bis ¤ (‡-Rennen, § # µ)",
  "Season: **Build**, # weeks to ¤ (‡ race, § # µ)": "Saison: **Aufbau**, # Wochen bis ¤ (‡-Rennen, § # µ)",
  "Season: **Peak**, # weeks to ¤ (‡ race, § # µ)": "Saison: **Spitze**, # Wochen bis ¤ (‡-Rennen, § # µ)",
  "Season: **Race day**, race day ¤ (‡ race, § # µ)": "Saison: **Renntag**, Renntag ¤ (‡-Rennen, § # µ)",
  "Season: **Race week**, # week to ¤ (‡ race, § # µ)": "Saison: **Rennwoche**, # Woche bis ¤ (‡-Rennen, § # µ)",
  "Season: **Taper**, # week to ¤ (‡ race, § # µ)": "Saison: **Tapering**, # Woche bis ¤ (‡-Rennen, § # µ)",
  "Season: **Taper**, # weeks to ¤ (‡ race, § # µ)": "Saison: **Tapering**, # Wochen bis ¤ (‡-Rennen, § # µ)",
  "Set by you: always used as is, never changed automatically": "Von dir gesetzt: wird immer unverändert genutzt und nie automatisch geändert",
  "Shoes, kit and number laid out; nothing new on race day": "Schuhe, Kleidung und Startnummer bereitgelegt; am Renntag nichts Neues",
  "Short and easy ahead of the race": "Kurz und locker vor dem Rennen",
  "Short and easy before the race": "Kurz und locker vor dem Rennen",
  "Short and sharp: intensity stays, volume drops": "Kurz und knackig: Die Intensität bleibt, der Umfang sinkt",
  "Short and sharp: keep the intensity": "Kurz und knackig: Halte die Intensität",
  "Short and sharp: openers today": "Kurz und knackig: heute Öffner",
  "Short and sharp: the intensity stays while the volume drops for next ¶'s race": "Kurz und knackig: Die Intensität bleibt, während der Umfang für das Rennen am nächsten ¶ sinkt",
  "Short and sharp: the intensity stays while the volume drops for ¶'s race": "Kurz und knackig: Die Intensität bleibt, während der Umfang für das Rennen am ¶ sinkt",
  "Short efforts keep your legs sharp": "Kurze Belastungen halten deine Beine spritzig",
  "Short hard efforts to lift your top-end power": "Kurze, harte Belastungen, um deine Spitzenleistung zu steigern",
  "Short night": "Kurze Nacht",
  "Short opener ride, then feet up: eat well, prepare, sleep": "Kurze Öffnerfahrt, dann Füße hoch: gut essen, vorbereiten, schlafen",
  "Short steps up are fine, then settle back to the flat band": "Kurze Steigerungen sind in Ordnung, danach zurück ins flache Band",
  "Short version": "Kurze Version",
  "Short, hard efforts like an attack or a short climb": "Kurze, harte Belastungen wie ein Angriff oder ein kurzer Anstieg",
  "Side lying, knees stacked; open the top arm to the back and follow it with your eyes": "Seitlage, Knie übereinander; oberen Arm nach hinten öffnen und mit den Augen folgen",
  "Side plank": "Seitstütz",
  "Signals look off, but the data is thin": "Die Werte wirken auffällig, aber die Datenlage ist dünn",
  "Signs that your body is under strain": "Zeichen, dass dein Körper unter Belastung steht",
  "Single-leg RDL": "Einbeiniges Rumänisches Kreuzheben",
  "Single-leg bridge": "Einbeinige Brücke",
  "Single-leg calf raise": "Einbeiniges Wadenheben",
  "Sips only": "Nur Schlucke",
  "Sit with both knees at # degrees and switch sides without using your hands": "Mit beiden Knien bei # Grad sitzen und die Seite ohne Hilfe der Hände wechseln",
  "Sleep": "Schlaf",
  "Sleep # h": "Schlaf # h",
  "Sleep debt": "Schlafschuld",
  "Sleep is training too": "Schlaf ist auch Training",
  "Sleep last night": "Schlaf letzte Nacht",
  "Sleep last night # h # (#-day average # h #)": "Schlaf letzte Nacht # h # (#-Tage-Schnitt # h #)",
  "Sleep last night # h # (#-day average # h #); Breathing rate # /min (+# vs your # /min baseline); Wrist temperature +# °C (warmer than your usual nights)": "Schlaf letzte Nacht # h # (#-Tage-Schnitt # h #); Atemfrequenz # /min (+# gegenüber deiner Basis von # /min); Handgelenktemperatur +# °C (wärmer als in deinen üblichen Nächten)",
  "Sleep quality": "Schlafqualität",
  "Sleep was # h #": "Der Schlaf dauerte # h #",
  "Sleep, eat well, a little mobility": "Schlafen, gut essen, ein bisschen Mobilität",
  "Sleep, stress and energy first; training stays light": "Zuerst Schlaf, Stress und Energie; das Training bleibt leicht",
  "Sleep: usual bedtime, alarm set, start time and route checked": "Schlaf: gewohnte Zubettgehzeit, Wecker gestellt, Startzeit und Strecke geprüft",
  "Slow and controlled; stop a set before your form breaks": "Langsam und kontrolliert; brich einen Satz ab, bevor die Form bricht",
  "Small carb snack or sips #–# min before the start": "Kleiner Kohlenhydrat-Snack oder Schlucke #–# min vor dem Start",
  "Smooth and steady; sit in the wind shadow, stay at the low end": "Rund und gleichmäßig; im Windschatten fahren, am unteren Ende bleiben",
  "Smooth, seated, #–# rpm": "Rund, sitzend, #–# U/min",
  "Spin easy, #+ rpm, so tomorrow's VO#max session lands": "Locker kurbeln, #+ U/min, damit die VO#max-Einheit morgen sitzt",
  "Spin easy, #+ rpm, so tomorrow's gravel session lands": "Locker kurbeln, #+ U/min, damit die Gravel-Einheit morgen sitzt",
  "Spin easy, #+ rpm, so tomorrow's sweet spot session lands": "Locker kurbeln, #+ U/min, damit die Sweet-Spot-Einheit morgen sitzt",
  "Spin easy, #+ rpm, so tomorrow's threshold session lands": "Locker kurbeln, #+ U/min, damit die Schwelleneinheit morgen sitzt",
  "Split squat": "Split Squat",
  "Sprint out of the saddle, then settle straight back into sweet spot: the race pattern of a short kicker": "Im Stehen sprinten, dann direkt zurück in den Sweet Spot: das Rennmuster eines kurzen Antritts",
  "Stack hips and feet, lift the hips off the mat, do not let the top hip sink": "Hüfte und Füße übereinander, Hüfte von der Matte heben, die obere Hüfte nicht absinken lassen",
  "Start at threshold, not above it, and empty the tank in the last quarter": "Starte an der Schwelle, nicht darüber, und gib im letzten Viertel alles",
  "Start controlled: the first hour below threshold (heart rate under # bpm); long races are decided late": "Starte kontrolliert: die erste Stunde unter der Schwelle (Herzfrequenz unter # bpm); lange Rennen werden spät entschieden",
  "Start controlled: the first hour below threshold (under # W); long races are decided late": "Starte kontrolliert: die erste Stunde unter der Schwelle (unter # W); lange Rennen werden spät entschieden",
  "Start drinking early; the first hour on the drink alone, gels from the second hour on": "Fang früh mit dem Trinken an; die erste Stunde nur Getränk, Gels ab der zweiten Stunde",
  "Start of week: fitness (CTL) #, form (TSB) +#, ACWR #": "Wochenstart: Fitness (CTL) #, Form (TSB) +#, ACWR #",
  "Start of week: fitness (CTL) #, form (TSB) −#, ACWR #": "Wochenstart: Fitness (CTL) #, Form (TSB) −#, ACWR #",
  "Start of week: fitness (CTL) #, form (TSB) −#, ACWR #, # build weeks in a row": "Wochenstart: Fitness (CTL) #, Form (TSB) −#, ACWR #, # Aufbauwochen in Folge",
  "Start within the first #–# min, then small amounts every #–# min": "Starte in den ersten #–# min, dann alle #–# min kleine Mengen",
  "Started the day at # from readiness and sleep": "Der Tag begann bei # aus Bereitschaft und Schlaf",
  "Steady Z# (RPE #–#): heart rate below # bpm, also on climbs; it drifts up late in the ride, so ease off rather than let it creep": "Gleichmäßig Z# (RPE #–#): Herzfrequenz unter # bpm, auch an Anstiegen; sie driftet spät in der Fahrt nach oben, nimm also lieber raus, statt sie kriechen zu lassen",
  "Steady Z# at #–# rpm": "Gleichmäßig Z# bei #–# U/min",
  "Steady Z# at #–# rpm, conversational (RPE #–#)": "Gleichmäßig Z# bei #–# U/min, im Gesprächstempo (RPE #–#)",
  "Steady Z#, climbs at most low tempo": "Gleichmäßig Z#, Anstiege höchstens im unteren Tempobereich",
  "Steady endurance builds your aerobic base": "Gleichmäßige Grundlagenausdauer baut deine aerobe Basis auf",
  "Step": "Stufe",
  "Step or stair, dumbbells optional": "Stufe oder Treppe, Kurzhanteln optional",
  "Step-up": "Step-up",
  "Steps close to your usual # a day": "Schritte nahe an deinen üblichen # pro Tag",
  "Stick along the spine, push the hips back until the hamstrings pull": "Stab entlang der Wirbelsäule, Hüfte nach hinten schieben, bis die Beinbeuger ziehen",
  "Still fine two days before the race": "Zwei Tage vor dem Rennen noch in Ordnung",
  "Stop if you feel worse": "Brich ab, wenn du dich schlechter fühlst",
  "Strain": "Belastung",
  "Strain needs your training log": "Belastung braucht dein Trainingslog",
  "Strength": "Kraft",
  "Strength maintenance": "Krafterhalt",
  "Stress": "Stress",
  "Stress needs about # weeks of daytime HRV or heart rate": "Stress braucht etwa # Wochen HRV oder Herzfrequenz tagsüber",
  "Stress needs daytime HRV or heart rate from Apple Health": "Stress braucht HRV oder Herzfrequenz tagsüber aus Apple Health",
  "Sweet spot": "Sweet Spot",
  "Sweet spot (short)": "Sweet Spot (kurz)",
  "Sweet spot level #": "Sweet-Spot-Level #",
  "Sweet spot style: more sweet spot and threshold, fewer VO#max sessions; a good fit for low volume": "Sweet-Spot-Stil: mehr Sweet Spot und Schwelle, weniger VO#max-Einheiten; passt gut zu geringem Umfang",
  "Sweet spot with sprints": "Sweet Spot mit Sprints",
  "Sweet spot with sprints (short)": "Sweet Spot mit Sprints (kurz)",
  "THR": "THR",
  "TSB": "TSB",
  "TSS # (HR)": "TSS # (HF)",
  "Take it a bit easier": "Nimm es etwas lockerer",
  "Taper": "Tapering",
  "Taper done": "Tapering abgeschlossen",
  "Taper starts in # day": "Tapering beginnt in # Tag",
  "Taper starts in # days": "Tapering beginnt in # Tagen",
  "Taper week": "Tapering-Woche",
  "Taper week: ¤ on § # µ": "Tapering-Woche: ¤ am § # µ",
  "Taper · # days · § # µ": "Tapering · # Tage · § # µ",
  "Taper · # h # · # key": "Tapering · # h # · # Schlüssel",
  "Taper · # h · # key": "Tapering · # h · # Schlüssel",
  "Taper · # min · # key": "Tapering · # min · # Schlüssel",
  "Taper · ¤": "Tapering · ¤",
  "Target for today: #–#": "Ziel für heute: #–#",
  "Targets #% lower: your last two threshold intervals sessions (§ # µ, § # µ) fell short of the plan (# of # intervals, then # of # intervals, below target power)": "Ziele #% niedriger: Deine letzten beiden Schwellenintervall-Einheiten (§ # µ, § # µ) blieben hinter dem Plan zurück (# von # Intervallen, dann # von # Intervallen, unter der Zielleistung)",
  "Targets stay; they go up when you rate a session easy": "Die Ziele bleiben; sie steigen, wenn du eine Einheit als leicht bewertest",
  "Tell the app when you are, and the weeks ahead update": "Sag der App, wann du wieder da bist, und die kommenden Wochen werden angepasst",
  "Tempo": "Tempo",
  "Tempo by intensity factor # (no power stream for zone detail)": "Tempo nach Intensitätsfaktor # (kein Leistungsstream für Zonendetails)",
  "Tempo ride (IF #): this is the grey zone": "Tempofahrt (IF #): Das ist die graue Zone",
  "Test": "Test",
  "Test day: do it fresh, after an easy day": "Testtag: Mach ihn ausgeruht, nach einem lockeren Tag",
  "Test once things are calmer": "Teste, sobald es ruhiger ist",
  "That is a lot of grey-zone riding": "Das ist viel Fahren in der grauen Zone",
  "That is on purpose": "Das ist Absicht",
  "That's fine: consistency beats catching up": "Kein Problem: Regelmäßigkeit schlägt Nachholen",
  "That's fine; aim for # next week": "Kein Problem; peile nächste Woche # an",
  "The VO#max intervals didn't fit around your available time without stacking hard days": "Die VO#max-Intervalle passten nicht in deine verfügbare Zeit, ohne harte Tage zu stapeln",
  "The build continues next week": "Der Aufbau geht nächste Woche weiter",
  "The day before: carb-rich meals (about #–# g per kg body weight), little fibre": "Am Vortag: kohlenhydratreiche Mahlzeiten (etwa #–# g pro kg Körpergewicht), wenig Ballaststoffe",
  "The first # min should feel too easy": "Die ersten # min sollten sich zu leicht anfühlen",
  "The long endurance ride moves to ¶ (dry), and ¶'s endurance comes here": "Die lange Grundlagenfahrt wandert auf ¶ (trocken), und die Grundlage vom ¶ kommt hierher",
  "The plan re-checks when you open the app": "Der Plan wird neu geprüft, wenn du die App öffnest",
  "The plan stays; go by feel": "Der Plan bleibt; fahr nach Gefühl",
  "The ride on § # µ was too easy for VO#max": "Die Fahrt am § # µ war zu locker für VO#max",
  "The ride on § # µ was too easy for gravel": "Die Fahrt am § # µ war zu locker für Gravel",
  "The ride on § # µ was too easy for sweet spot": "Die Fahrt am § # µ war zu locker für Sweet Spot",
  "The ride on § # µ was too easy for threshold": "Die Fahrt am § # µ war zu locker für Schwelle",
  "The threshold moves to ¶": "Die Schwelle wandert auf ¶",
  "The week target is out of reach without cramming in the missed sessions": "Das Wochenziel ist ohne Nachquetschen der verpassten Einheiten nicht erreichbar",
  "The weekend ride is planned as true Z#: stay below # W / # bpm, even on climbs and in a group": "Die Wochenendfahrt ist als echtes Z# geplant: Bleib unter # W / # bpm, auch an Anstiegen und in der Gruppe",
  "The weeks after it are a projection: they assume you ride the plan and update after every ride": "Die Wochen danach sind eine Projektion: Sie gehen davon aus, dass du den Plan fährst, und werden nach jeder Fahrt aktualisiert",
  "This week": "Diese Woche",
  "This week is the Coach tab": "Diese Woche ist der Coach-Tab",
  "Threshold": "Schwelle",
  "Threshold #": "Schwelle #",
  "Threshold / sweet spot": "Schwelle / Sweet Spot",
  "Threshold / sweet spot by intensity factor # (no power stream for zone detail)": "Schwelle / Sweet Spot nach Intensitätsfaktor # (kein Leistungsstream für Zonendetails)",
  "Threshold intervals": "Schwellenintervalle",
  "Threshold intervals (short)": "Schwellenintervalle (kurz)",
  "Threshold intervals moved from today to § # µ": "Schwellenintervalle von heute auf § # µ verschoben",
  "Threshold intervals moved to § # µ (holiday on § # µ)": "Schwellenintervalle auf § # µ verschoben (Urlaub am § # µ)",
  "Threshold intervals moved to ¶ as you asked": "Schwellenintervalle wie gewünscht auf ¶ verschoben",
  "Threshold level #": "Schwellen-Level #",
  "Time-crunched: # key sessions, shorter endurance rides and no junk miles; load and ramp limits unchanged": "Zeitknapp: # Schlüsseleinheiten, kürzere Grundlagenfahrten und keine Junk Miles; Last- und Anstiegsgrenzen unverändert",
  "Today": "Heute",
  "Today's strain of # uses energy": "Die heutige Belastung von # kostet Energie",
  "Today: you feel great, but your recovery markers are low": "Heute: Du fühlst dich großartig, aber deine Erholungswerte sind niedrig",
  "Today: you said you feel off (HRV and sleep look normal, so likely fatigue or stress rather than illness)": "Heute: Du hast gesagt, dass du dich nicht gut fühlst (HRV und Schlaf sehen normal aus, also wohl eher Müdigkeit oder Stress als Krankheit)",
  "Today: you said you feel worse than usual": "Heute: Du hast gesagt, dass du dich schlechter fühlst als sonst",
  "Today: you said you have heavy legs and are stressed": "Heute: Du hast gesagt, dass du schwere Beine hast und gestresst bist",
  "Tomorrow · ¤": "Morgen · ¤",
  "Too easy": "Zu leicht",
  "Too hard": "Zu hart",
  "Too much grey zone": "Zu viel graue Zone",
  "Too much grey-zone riding (#% in Z#)": "Zu viel Fahren in der grauen Zone (#% in Z#)",
  "HRV below your normal range": "HRV unter deinem Normalbereich",
  "fitness dropping (fine if it was a planned recovery week)": "Fitness sinkt (in Ordnung, wenn es eine geplante Erholungswoche war)",
  "Too much hard riding": "Zu viel hartes Fahren",
  "Too much hard riding for the volume": "Zu viel hartes Fahren für den Umfang",
  "Top leg on the bench, hips lifted in one line; start on the knees if it is too hard": "Oberes Bein auf der Bank, Hüfte in einer Linie angehoben; bei zu schwerer Ausführung auf den Knien beginnen",
  "Training": "Training",
  "Training adds to it": "Training kommt dazu",
  "Training load today: # TSS": "Trainingslast heute: # TSS",
  "Training week": "Trainingswoche",
  "Travel (# µ–# µ): no training planned": "Reise (# µ–# µ): kein Training geplant",
  "Travel: no training planned": "Reise: kein Training geplant",
  "Trends need about three weeks of Apple Health data": "Trends brauchen etwa drei Wochen an Apple-Health-Daten",
  "Uncertain: your last hard effort was # months ago, so the estimate has been lowered by #%": "Unsicher: Deine letzte harte Belastung liegt # Monate zurück, daher wurde die Schätzung um #% gesenkt",
  "Under an hour: no food needed during the race; a few sips of sports drink (or a carb mouth rinse) are enough": "Unter einer Stunde: Während des Rennens ist kein Essen nötig; ein paar Schlucke Sportgetränk (oder eine Kohlenhydrat-Mundspülung) reichen",
  "Untracked activity": "Nicht erfasste Aktivität",
  "Unwell: rest": "Unwohl: Ruhe",
  "Up from #% in the # days before": "Hoch von #% in den # Tagen davor",
  "Recovery week: # build weeks in a row: time to absorb the work (#+# rhythm: set in your settings)": "Erholungswoche: # Aufbauwochen in Folge: Zeit, die Arbeit zu verarbeiten (#+#-Rhythmus: in deinen Einstellungen festgelegt)",
  "Recovery week: # build weeks in a row: time to absorb the work (#+# rhythm: your HRV dropped in week # of # of the last # build blocks)": "Erholungswoche: # Aufbauwochen in Folge: Zeit, die Arbeit zu verarbeiten (#+#-Rhythmus: deine HRV fiel in Woche # in # der letzten # Aufbaublöcke)",
  "Recovery week: # build weeks in a row: time to absorb the work (#+# rhythm: your key sessions felt harder in week # of the last # build blocks)": "Erholungswoche: # Aufbauwochen in Folge: Zeit, die Arbeit zu verarbeiten (#+#-Rhythmus: deine Schlüsseleinheiten fühlten sich in Woche # der letzten # Aufbaublöcke härter an)",
  "Recovery week: # build weeks in a row: time to absorb the work (#+# rhythm: your resting heart rate rose in week # of # of the last # build blocks)": "Erholungswoche: # Aufbauwochen in Folge: Zeit, die Arbeit zu verarbeiten (#+#-Rhythmus: dein Ruhepuls stieg in Woche # in # der letzten # Aufbaublöcke)",
  "Recovery week: form is deep (TSB -#)": "Erholungswoche: Form ist tief (TSB -#)",
  "Recovery week: you marked this week as easy": "Erholungswoche: Du hast diese Woche als locker markiert",
  "Recovery week: you reported cold symptoms above the neck": "Erholungswoche: Du hast Erkältungssymptome oberhalb des Halses gemeldet",
  "Recovery week: you reported fever or symptoms below the neck": "Erholungswoche: Du hast Fieber oder Symptome unterhalb des Halses gemeldet",
  "Recovery week: you're getting back from being ill": "Erholungswoche: Du kommst gerade aus einer Krankheit zurück",
  "Upper body": "Oberkörper",
  "Use food and drink you know from training": "Nutze Essen und Trinken, die du aus dem Training kennst",
  "Use only what you have practised on long training rides": "Nutze nur, was du auf langen Trainingsfahrten geübt hast",
  "Usual for you (# /min)": "Üblich für dich (# /min)",
  "Usual for you (#% deep + REM)": "Üblich für dich (#% Tief- + REM-Schlaf)",
  "Usual for you, given your resting rate": "Üblich für dich, gemessen an deinem Ruhepuls",
  "VO#": "VO#",
  "VO#max / intervals": "VO#max / Intervalle",
  "VO#max intervals": "VO#max-Intervalle",
  "VO#max intervals (short)": "VO#max-Intervalle (kurz)",
  "VO#max intervals moved to § # µ (no time on § # µ)": "VO#max-Intervalle auf § # µ verschoben (keine Zeit am § # µ)",
  "VO#max intervals moved to § # µ (only # min on § # µ)": "VO#max-Intervalle auf § # µ verschoben (nur # min am § # µ)",
  "VO#max intervals moved to ¶ instead of ¶: it would put two hard days in a row": "VO#max-Intervalle auf ¶ statt ¶ verschoben: Sonst gäbe es zwei harte Tage hintereinander",
  "VO#max level #": "VO#max-Level #",
  "Very easy (RPE #–#), #+ rpm": "Sehr locker (RPE #–#), #+ U/min",
  "Very easy spin to loosen the legs": "Sehr lockeres Ausrollen, um die Beine zu lösen",
  "Very easy, #+ rpm": "Sehr locker, #+ U/min",
  "Very even pacing (VI #)": "Sehr gleichmäßiges Tempo (VI #)",
  "Very fresh": "Sehr frisch",
  "Very high": "Sehr hoch",
  "Very high strain today": "Sehr hohe Belastung heute",
  "Very low": "Sehr niedrig",
  "Very short night": "Sehr kurze Nacht",
  "Volume about #% lower while the intensity stays (short versions of the key sessions), no long ride": "Umfang etwa #% niedriger, während die Intensität bleibt (kurze Versionen der Schlüsseleinheiten), keine lange Fahrt",
  "Volume about half, short and sharp, one rest day, opener the day before": "Umfang etwa halbiert, kurz und knackig, ein Ruhetag, Öffner am Vortag",
  "Volume comes down, intensity stays": "Der Umfang sinkt, die Intensität bleibt",
  "Volume down by about half while the intensity stays: one short, sharp session, a rest day two days before and an opener the day before": "Umfang etwa halbiert, während die Intensität bleibt: eine kurze, knackige Einheit, ein Ruhetag zwei Tage vorher und ein Öffner am Vortag",
  "Warm up #–# min easy": "Wärm dich #–# min locker auf",
  "Warm up #–# min with #–# short hard efforts, then race": "Wärm dich #–# min auf, mit #–# kurzen harten Belastungen, dann Rennen",
  "Warm up #–# min with #–# × # min hard": "Wärm dich #–# min auf, mit #–# × # min hart",
  "Warm up, start easy, eat on schedule": "Aufwärmen, locker starten, nach Plan essen",
  "Warm, # °C: more drink and salt than usual": "Warm, # °C: mehr Getränk und Salz als sonst",
  "Warm-up: # min easy, then # × # min building to #–# W, # × # s sprints": "Einfahren: # min locker, dann # × # min Steigerung bis #–# W, # × # s Sprints",
  "Warm-up: # min easy, then # × # min building to race effort, # × # s sprints": "Einfahren: # min locker, dann # × # min Steigerung bis zur Renn-Intensität, # × # s Sprints",
  "Warm-up: #–# min easy, then # × # min building to #–# W, #–# min easy between": "Einfahren: #–# min locker, dann # × # min Steigerung bis #–# W, dazwischen #–# min locker",
  "Warm-up: #–# min easy, then # × # min building to race effort, #–# min easy between": "Einfahren: #–# min locker, dann # × # min Steigerung bis zur Renn-Intensität, dazwischen #–# min locker",
  "Warm: # °C forecast during the ride": "Warm: # °C Vorhersage während der Fahrt",
  "Warmer than your usual nights": "Wärmer als in deinen üblichen Nächten",
  "Water is enough: about # ml an hour": "Wasser reicht: etwa # ml pro Stunde",
  "Water is enough; drink to thirst": "Wasser reicht; trink nach Durst",
  "Watts are # W FTP × the intensity band; heart rate lags, so power comes first": "Die Watt sind # W FTP × das Intensitätsband; die Herzfrequenz hinkt hinterher, deshalb kommt die Leistung zuerst",
  "We re-check that morning": "Wir prüfen es an dem Morgen erneut",
  "Week": "Woche",
  "Week fitted to your # h": "Woche an deine # h angepasst",
  "Week of # µ": "Woche vom # µ",
  "Week of # µ (current)": "Woche vom # µ (aktuell)",
  "Weight at the chest, sit down between the heels, knees track over the toes": "Gewicht an der Brust, zwischen die Fersen absenken, Knie über den Zehen",
  "Well below your normal #–# ms this week": "Deutlich unter deinem Normalbereich von #–# ms diese Woche",
  "Well-balanced week": "Ausgewogene Woche",
  "With fever or chest symptoms, no training at all": "Mit Fieber oder Brustsymptomen kein Training",
  "Within your normal #–# ms this week": "Innerhalb deines Normalbereichs von #–# ms diese Woche",
  "Wrist temperature": "Handgelenktemperatur",
  "You have no time today: rest day": "Du hast heute keine Zeit: Ruhetag",
  "You marked this week as easy: a recovery week": "Du hast diese Woche als locker markiert: eine Erholungswoche",
  "You nailed your last threshold intervals session on § # µ (score #)": "Du hast deine letzte Schwellenintervall-Einheit am § # µ gemeistert (Wert #)",
  "You said you feel off": "Du hast gesagt, dass du dich nicht gut fühlst",
  "You said you feel off (HRV and sleep look normal, so likely fatigue or stress rather than illness): do the session, but cut the main set by a third and stop if power fades or heart rate runs unusually high": "Du hast gesagt, dass du dich nicht gut fühlst (HRV und Schlaf sehen normal aus, also wohl eher Müdigkeit oder Stress als Krankheit): Mach die Einheit, kürze aber den Hauptteil um ein Drittel und brich ab, wenn die Leistung nachlässt oder die Herzfrequenz ungewöhnlich hoch läuft",
  "You said you feel worse than usual": "Du hast gesagt, dass du dich schlechter fühlst als sonst",
  "You said you feel worse than usual: do the session, but cut the main set by a third and stop if power fades or heart rate runs unusually high": "Du hast gesagt, dass du dich schlechter fühlst als sonst: Mach die Einheit, kürze aber den Hauptteil um ein Drittel und brich ab, wenn die Leistung nachlässt oder die Herzfrequenz ungewöhnlich hoch läuft",
  "You should feel fresher every day": "Du solltest dich jeden Tag frischer fühlen",
  "You train about # h # a week: time-crunched mode may suit you (Settings → Training)": "Du trainierst etwa # h # pro Woche: Der Zeitknapp-Modus könnte zu dir passen (Einstellungen → Training)",
  "You train about # h a week: time-crunched mode may suit you (Settings → Training)": "Du trainierst etwa # h pro Woche: Der Zeitknapp-Modus könnte zu dir passen (Einstellungen → Training)",
  "You train about # min a week: time-crunched mode may suit you (Settings → Training)": "Du trainierst etwa # min pro Woche: Der Zeitknapp-Modus könnte zu dir passen (Einstellungen → Training)",
  "Your FTP of # W is uncertain, but no test this week (a race is close)": "Dein FTP von # W ist unsicher, aber diese Woche gibt es keinen Test (ein Rennen steht nah bevor)",
  "Your FTP of # W is uncertain, but no test this week (race week or taper)": "Dein FTP von # W ist unsicher, aber diese Woche gibt es keinen Test (Rennwoche oder Tapering)",
  "Your FTP of # W is uncertain, but no test this week (recovery week)": "Dein FTP von # W ist unsicher, aber diese Woche gibt es keinen Test (Erholungswoche)",
  "Your body looks calm today": "Dein Körper wirkt heute ruhig",
  "Your body shows signs of a demanding day": "Dein Körper zeigt Zeichen eines fordernden Tages",
  "Your easy-week request is not applied: race and taper weeks stay as they are": "Dein Wunsch nach einer lockeren Woche wird nicht umgesetzt: Rennwochen und Tapering bleiben, wie sie sind",
  "Your fatigue resistance is low (after # kJ you hold #% of your best #-min power), so the #/#s and the long ride's late efforts come first": "Deine Ermüdungsresistenz ist niedrig (nach # kJ hältst du #% deiner besten #-min-Leistung), deshalb kommen die #/#-s-Intervalle und die späten Belastungen der langen Fahrt zuerst",
  "Your last # weeks: #% easy, #% Z#, #% Z#+ (target about # / # / #)": "Deine letzten # Wochen: #% locker, #% Z#, #% Z#+ (Ziel etwa # / # / #)",
  "Your last easy ride (§ # µ) was too hard: #% of the ride was above # W, over the easy cap of # W": "Deine letzte lockere Fahrt (§ # µ) war zu hart: #% der Fahrt lagen über # W, über der Obergrenze von # W für lockere Fahrten",
  "Your last easy ride (§ # µ) was too hard: the average heart rate was # bpm while easy rides stay below # bpm": "Deine letzte lockere Fahrt (§ # µ) war zu hart: Die Herzfrequenz lag im Schnitt bei # bpm, während lockere Fahrten unter # bpm bleiben",
  "Your last easy ride (§ # µ) was too hard: the intensity factor was # while easy rides stay below #": "Deine letzte lockere Fahrt (§ # µ) war zu hart: Der Intensitätsfaktor lag bei #, während lockere Fahrten unter # bleiben",
  "Your last easy ride (§ # µ) was too hard: the intensity was # while easy rides stay below #": "Deine letzte lockere Fahrt (§ # µ) war zu hart: Die Intensität lag bei #, während lockere Fahrten unter # bleiben",
  "Your last hard effort was # months ago": "Deine letzte harte Belastung liegt # Monate zurück",
  "Your new FTP is #% of the #-minute average power": "Dein neuer FTP beträgt #% der Durchschnittsleistung über # Minuten",
  "Your power fades late in long rides: long rides with late efforts and #/# surges build it": "Deine Leistung lässt spät in langen Fahrten nach: Lange Fahrten mit späten Belastungen und #/#-Antritten bauen sie auf",
  "Your strength session on § # µ felt easy: the next one is a step harder": "Deine Krafteinheit am § # µ fühlte sich leicht an: Die nächste ist eine Stufe härter",
  "Your strength session on § # µ was too hard to finish: the next one is a step easier": "Deine Krafteinheit am § # µ war zu hart zum Durchhalten: Die nächste ist eine Stufe leichter",
  "Your ‡ race is a run: heart-rate targets until it is done": "Dein ‡-Rennen ist ein Lauf: Ziele nach Herzfrequenz, bis es vorbei ist",
  "Your ‡ race is a run: targets by heart rate": "Dein ‡-Rennen ist ein Lauf: Ziele nach Herzfrequenz",
  "Zwift session #": "Zwift-Einheit #",
  "Zwift · # min · # min at #% FTP, nothing harder · from the library": "Zwift · # min · # min bei #% FTP, nichts Härteres · aus der Bibliothek",
  "Zwift · # min · # × # min at FTP · from the library": "Zwift · # min · # × # min bei FTP · aus der Bibliothek",
  "Zwift · # min · Z# with short #% cadence spins · from the library": "Zwift · # min · Z# mit kurzen Trittfrequenz-Spins bei #% · aus der Bibliothek",
  "Zwift · # × # min at FTP, # min Z# between · from the library": "Zwift · # × # min bei FTP, dazwischen # min Z# · aus der Bibliothek",
  "about # g carbs per hour": "etwa # g Kohlenhydrate pro Stunde",
  "above normal": "über normal",
  "after ¤ (§ # µ)": "nach ¤ (§ # µ)",
  "below normal": "unter normal",
  "below usual": "unter üblich",
  "by feel: it lags on # s efforts": "nach Gefühl: Sie hinkt bei #-s-Belastungen hinterher",
  "by feel: it lags on short efforts": "nach Gefühl: Sie hinkt bei kurzen Belastungen hinterher",
  "calibrated from your power data": "aus deinen Leistungsdaten kalibriert",
  "close to your usual nights": "nahe an deinen üblichen Nächten",
  "daytime HRV spot samples only, which are noisy": "nur HRV-Stichproben tagsüber, die verrauscht sind",
  "daytime HRV spot samples only, which are noisy; latest data is from yesterday": "nur HRV-Stichproben tagsüber, die verrauscht sind; die neuesten Daten sind von gestern",
  "daytime HRV spot samples only, which are noisy; your HRV readings vary a lot from day to day": "nur HRV-Stichproben tagsüber, die verrauscht sind; deine HRV-Messungen schwanken von Tag zu Tag stark",
  "easy share only #% (aim for about #%)": "Anteil locker nur #% (Ziel etwa #%)",
  "easy · Z# · Z#+ (target # · # · #)": "locker · Z# · Z#+ (Ziel # · # · #)",
  "far below normal": "weit unter normal",
  "feel great": "fühlst dich großartig",
  "feel off": "fühlst dich nicht gut",
  "feel worse than usual": "fühlst dich schlechter als sonst",
  "fitness #": "Fitness #",
  "fitness # and no drop in readiness or RPE through week # of # of the last # build blocks": "Fitness # und kein Abfall bei Bereitschaft oder RPE bis Woche # in # der letzten # Aufbaublöcke",
  "fitness ramp too steep (over +# CTL/week): injury and illness risk": "Fitnessanstieg zu steil (über +# CTL/Woche): Verletzungs- und Krankheitsrisiko",
  "from §": "ab §",
  "gran fondo": "Gran Fondo",
  "gravel race": "Gravel-Rennen",
  "have heavy legs and are stressed": "hast schwere Beine und bist gestresst",
  "heavy legs, stressed": "schwere Beine, gestresst",
  "in progress": "läuft",
  "last hard effort # months ago": "letzte harte Belastung vor # Monaten",
  "less deep and REM sleep and more time awake than usual; not enough on its own to change today's plan": "weniger Tief- und REM-Schlaf und mehr Wachzeit als üblich; allein nicht genug, um den heutigen Plan zu ändern",
  "load held steady": "Last stabil gehalten",
  "load well below your recent level": "Last deutlich unter deinem jüngsten Niveau",
  "no HRV reading for last night": "keine HRV-Messung für letzte Nacht",
  "no sleep stages": "keine Schlafphasen",
  "no sleep stages; under # weeks of history": "keine Schlafphasen; weniger als # Wochen Verlauf",
  "only # HRV readings this week": "nur # HRV-Messungen diese Woche",
  "only # HRV readings this week; daytime HRV spot samples only, which are noisy": "nur # HRV-Messungen diese Woche; nur HRV-Stichproben tagsüber, die verrauscht sind",
  "only # HRV readings this week; daytime HRV spot samples only, which are noisy; latest data is from yesterday": "nur # HRV-Messungen diese Woche; nur HRV-Stichproben tagsüber, die verrauscht sind; die neuesten Daten sind von gestern",
  "only # days of HRV so far, about # are needed for your personal normal range": "bisher nur # Tage HRV, etwa # werden für deinen persönlichen Normalbereich gebraucht",
  "only # nights of history": "nur # Nächte Verlauf",
  "only # of the last # build blocks showed a drop in week #": "nur # der letzten # Aufbaublöcke zeigten in Woche # einen Abfall",
  "planned session": "geplante Einheit",
  "planned session, eased for readiness": "geplante Einheit, wegen der Bereitschaft entschärft",
  "productive build": "produktiver Aufbau",
  "productive fatigue": "produktive Müdigkeit",
  "rest day": "Ruhetag",
  "road race": "Straßenrennen",
  "safe band": "sicherer Bereich",
  "same as your # bpm baseline": "wie deine Basis von # bpm",
  "set in your settings": "in deinen Einstellungen festgelegt",
  "set manually": "manuell gesetzt",
  "sleep, #-day average": "Schlaf, #-Tage-Schnitt",
  "start near # W, then as even as you can": "starte bei etwa # W, dann so gleichmäßig wie möglich",
  "target #–#": "Ziel #–#",
  "the default until there are two build blocks with readiness or RPE data": "der Standard, bis es zwei Aufbaublöcke mit Bereitschafts- oder RPE-Daten gibt",
  "time trial": "Zeitfahren",
  "under # weeks of history": "weniger als # Wochen Verlauf",
  "up to # /min": "bis zu # /min",
  "up to # bpm": "bis zu # bpm",
  "used as is": "unverändert genutzt",
  "usual (# /min baseline)": "üblich (Basis # /min)",
  "usual (#% deep + REM)": "üblich (#% Tief- + REM-Schlaf)",
  "warmer than your usual nights": "wärmer als in deinen üblichen Nächten",
  "warmer than your usual nights; not enough on its own to change today's plan": "wärmer als in deinen üblichen Nächten; allein nicht genug, um den heutigen Plan zu ändern",
  "within +# °C of usual": "innerhalb von +# °C des Üblichen",
  "worse than usual": "schlechter als sonst",
  "your HRV dropped in week # of # of the last # build blocks": "deine HRV fiel in Woche # in # der letzten # Aufbaublöcke",
  "your key sessions felt harder in week # of the last # build blocks": "deine Schlüsseleinheiten fühlten sich in Woche # der letzten # Aufbaublöcke härter an",
  "your normal range is #–# ms": "dein Normalbereich ist #–# ms",
  "your normal range rests on only # days": "dein Normalbereich beruht auf nur # Tagen",
  "your normal range rests on only # days; latest data is from yesterday": "dein Normalbereich beruht auf nur # Tagen; die neuesten Daten sind von gestern",
  "your normal range rests on only # days; no HRV reading for last night": "dein Normalbereich beruht auf nur # Tagen; keine HRV-Messung für letzte Nacht",
  "your readiness and RPE held through week # of the last # build blocks": "deine Bereitschaft und dein RPE hielten bis Woche # der letzten # Aufbaublöcke",
  "your resting heart rate rose in week # of # of the last # build blocks": "dein Ruhepuls stieg in Woche # in # der letzten # Aufbaublöcke",
  "¤ (‡ race, ¶) falls into the taper for ¤: it is the last hard effort, with one easy day after": "¤ (‡-Rennen, ¶) fällt ins Tapering für ¤: Es ist die letzte harte Belastung, mit einem lockeren Tag danach",
  "¤ (‡ race, ¶): # lighter days with an opener before it, # easy days after": "¤ (‡-Rennen, ¶): # leichtere Tage mit einem Öffner davor, # lockere Tage danach",
  "¤ is the last hard effort of your taper for ¤": "¤ ist die letzte harte Belastung deines Taperings für ¤",
  "¤: pacing, fuel plan and checklist are ready": "¤: Pacing, Verpflegungsplan und Checkliste sind bereit",
  "§ # µ: cut to # min to fit your time": "§ # µ: auf # min gekürzt, damit es in deine Zeit passt",
  "§ # µ: cut to # min to fit your time, so no late efforts today": "§ # µ: auf # min gekürzt, damit es in deine Zeit passt, deshalb heute keine späten Belastungen",
  "§ # µ: endurance suggested indoors (gusts up to # km/h)": "§ # µ: Grundlage drinnen empfohlen (Böen bis # km/h)",
  "§ # µ: endurance suggested indoors (ice risk (-# °C and wet roads))": "§ # µ: Grundlage drinnen empfohlen (Glättegefahr (-# °C und nasse Straßen))",
  "§ # µ: endurance suggested indoors (rain (# mm even in the best # h window, # mm over the day))": "§ # µ: Grundlage drinnen empfohlen (Regen (# mm selbst im besten #-h-Fenster, # mm über den Tag))",
  "§ # µ: long endurance ride suggested indoors (gusts up to # km/h)": "§ # µ: lange Grundlagenfahrt drinnen empfohlen (Böen bis # km/h)",
  "§ # µ: long endurance ride suggested indoors (ice risk (-# °C and wet roads))": "§ # µ: lange Grundlagenfahrt drinnen empfohlen (Glättegefahr (-# °C und nasse Straßen))",
  "§ # µ: long endurance ride suggested indoors (only about # h of daylight for a # h # ride)": "§ # µ: lange Grundlagenfahrt drinnen empfohlen (nur etwa # h Tageslicht für eine Fahrt von # h #)",
  "§ # µ: long endurance ride suggested indoors (rain (# mm even in the best # h window, # mm over the day))": "§ # µ: lange Grundlagenfahrt drinnen empfohlen (Regen (# mm selbst im besten #-h-Fenster, # mm über den Tag))",
  "§ # µ: no time, so it's a rest day": "§ # µ: keine Zeit, also Ruhetag",
  "§ # µ: only # min today: skip the ride": "§ # µ: heute nur # min: Lass die Fahrt aus",
  "±# min": "±# min",
  "µ # · # h # · # race": "µ # · # h # · # Rennen",
  "µ # · # h # · # races": "µ # · # h # · # Rennen",
  "µ # · # h · # race": "µ # · # h · # Rennen",
  "µ # · # h · # races": "µ # · # h · # Rennen",
  "µ # · # min": "µ # · # min",
  "µ # · # min · # race": "µ # · # min · # Rennen",
  "¶ is a rest day: next ¶'s race comes first": "¶ ist ein Ruhetag: Das Rennen am nächsten ¶ geht vor",
  "¶ is a rest day: ¶'s race comes first": "¶ ist ein Ruhetag: Das Rennen am ¶ geht vor",
  "¶ is short and easy because of next ¶'s race": "¶ ist kurz und locker wegen des Rennens am nächsten ¶",
  "¶ is short and easy because of ¶'s race": "¶ ist kurz und locker wegen des Rennens am ¶",
  "¶ is short with a few openers because of next ¶'s race: sharp legs, no fatigue": "¶ ist kurz mit ein paar Öffnern wegen des Rennens am nächsten ¶: spritzige Beine, keine Müdigkeit",
  "¶ is short with a few openers because of ¶'s race: sharp legs, no fatigue": "¶ ist kurz mit ein paar Öffnern wegen des Rennens am ¶: spritzige Beine, keine Müdigkeit",
  "¶: gusts up to # km/h forecast": "¶: Böen bis # km/h vorhergesagt",
  "¶: gusts up to # km/h forecast for the endurance": "¶: Böen bis # km/h für die Grundlage vorhergesagt",
  "¶: gusts up to # km/h forecast for the long endurance ride": "¶: Böen bis # km/h für die lange Grundlagenfahrt vorhergesagt",
  "¶: ice risk (-# °C and wet roads) forecast for the endurance": "¶: Glättegefahr (-# °C und nasse Straßen) für die Grundlage vorhergesagt",
  "¶: ice risk (-# °C and wet roads) forecast for the long endurance ride": "¶: Glättegefahr (-# °C und nasse Straßen) für die lange Grundlagenfahrt vorhergesagt",
  "¶: only about # h of daylight for a # h # ride forecast for the long endurance ride": "¶: nur etwa # h Tageslicht für eine Fahrt von # h # bei der langen Grundlagenfahrt",
  "¶: rain (# mm even in the best # h window, # mm over the day) forecast": "¶: Regen vorhergesagt (# mm selbst im besten #-h-Fenster, # mm über den Tag)",
  "¶: rain (# mm even in the best # h window, # mm over the day) forecast for the endurance": "¶: Regen für die Grundlage vorhergesagt (# mm selbst im besten #-h-Fenster, # mm über den Tag)",
  "¶: rain (# mm even in the best # h window, # mm over the day) forecast for the long endurance ride": "¶: Regen für die lange Grundlagenfahrt vorhergesagt (# mm selbst im besten #-h-Fenster, # mm über den Tag)",
  "−# bpm vs your usual # bpm": "−# bpm gegenüber deinen üblichen # bpm",
  "−# in # days": "−# in # Tagen",
  "−# vs your # bpm baseline": "−# gegenüber deiner Basis von # bpm",
  "≈ # W average (IF #)": "≈ # W im Schnitt (IF #)",
  "‡ road race · ≈ # h #": "Straßenrennen (‡) · ≈ # h #",
  "‡ time trial · # min": "Zeitfahren (‡) · # min",
  "¤ (‡ race, ¶) counts as a hard training day: no taper, no intervals the day before or after": "¤ (‡-Rennen, ¶) zählt als harter Trainingstag: kein Tapering, keine Intervalle am Tag davor oder danach",
  "¤ (‡ race) is this week's hard day: race it as training, no taper": "¤ (‡-Rennen) ist der harte Tag dieser Woche: Fahr es als Training, kein Tapering",
  "¤ (‡ race, ¶) is # day before your ‡ race ¤: ride it easy or skip it, the ‡ race comes first": "¤ (‡-Rennen, ¶) liegt # Tag vor deinem ‡-Rennen ¤: Fahr es locker oder lass es aus, das ‡-Rennen geht vor",
  "¤ is too close to your ‡ race (¤): ride it easy or skip it": "¤ liegt zu nah an deinem ‡-Rennen (¤): Fahr es locker oder lass es aus",
  "¤ falls inside your travel block: races stay in the plan": "¤ liegt in deinem Reiseblock: Rennen bleiben im Plan",
  "¤ falls inside your holiday block: races stay in the plan": "¤ liegt in deinem Urlaubsblock: Rennen bleiben im Plan",
  "¤ falls inside your illness block: races stay in the plan": "¤ liegt in deinem Krankheitsblock: Rennen bleiben im Plan",
  "¤ falls inside your blocked days: races stay in the plan": "¤ liegt in deinen gesperrten Tagen: Rennen bleiben im Plan",
  "Remove the race if you won't start": "Entferne das Rennen, wenn du nicht startest",
  "All bike": "Alle Räder",
  "Last # days": "Letzte # Tage",
  "All time": "Gesamte Zeit",
  "This season": "Diese Saison",
  "This year": "Dieses Jahr",
  "Last year": "Letztes Jahr",
  "Custom range": "Eigener Zeitraum",
  "Previous period": "Vorheriger Zeitraum",
  "A year earlier": "Ein Jahr zuvor",
  "None": "Keine",
  "Road": "Straße",
  "Gravel": "Gravel",
  "Indoor": "Indoor",
  "model at # min": "Modell bei # min",
  "Less certain: your efforts scatter around the model": "Weniger sicher: Deine Belastungen streuen um das Modell",
  "Less certain: no all-out anaerobic effort in this window": "Weniger sicher: In diesem Zeitraum gibt es keine anaerobe Maximalbelastung",
  "Less certain: no all-out sprint effort in this window": "Weniger sicher: In diesem Zeitraum gibt es keine Maximalbelastung im Sprint",
  "Less certain: no all-out VO#max effort in this window": "Weniger sicher: In diesem Zeitraum gibt es keine VO#max-Maximalbelastung",
  "Less certain: no all-out threshold effort in this window": "Weniger sicher: In diesem Zeitraum gibt es keine Maximalbelastung an der Schwelle",
  "Good fit: hard efforts at every duration": "Gute Passung: harte Belastungen in jeder Dauer",
  "Only the 2-20 min model: too few short or long efforts": "Nur das 2–20-min-Modell: zu wenige kurze oder lange Belastungen",
  "Modelled FTP # W matches the plan's # W": "Modellierter FTP von # W passt zum Plan-FTP von # W",
  "Modelled FTP # W is #% above the plan's # W. The plan keeps its own estimate": "Modellierter FTP von # W liegt #% über dem Plan-FTP von # W. Der Plan behält seine eigene Schätzung",
  "Modelled FTP # W is #% below the plan's # W. The plan keeps its own estimate": "Modellierter FTP von # W liegt #% unter dem Plan-FTP von # W. Der Plan behält seine eigene Schätzung",
  "Modelled FTP # W": "Modellierter FTP # W",
  "From the model at # min": "Aus dem Modell bei # min",
  "From the model at # min, fitted to # of your hardest efforts": "Aus dem Modell bei # min, angepasst an # deiner härtesten Belastungen",
  "Your # min # W on # µ agrees": "Deine # min mit # W am # µ passen dazu",
  "Your # h # W on # µ agrees": "Deine # h mit # W am # µ passen dazu",
  "From your # min # W on # µ (#%)": "Aus deinen # min mit # W am # µ (#%)",
  "From your # h # W on # µ": "Aus deiner # h mit # W am # µ",
  "From your # min # W on # µ": "Aus deinen # min mit # W am # µ",
  "before this window": "vor diesem Zeitraum",
  "counted at #%": "mit #% gewertet",
  "The model alone gives # W": "Das Modell allein ergibt # W",
  "No threshold effort in this window comes within #% of it": "Keine Schwellenbelastung in diesem Zeitraum kommt auf #% an sie heran",
  "No all-out threshold effort in this window": "In diesem Zeitraum gibt es keine Maximalbelastung an der Schwelle",
  "# new all-time best in # days": "# neue Allzeit-Bestleistung in # Tagen",
  "# new all-time bests in # days": "# neue Allzeit-Bestleistungen in # Tagen",
  "# best of the last # months in # days": "# Bestleistung der letzten # Monate in # Tagen",
  "# bests of the last # months in # days": "# Bestleistungen der letzten # Monate in # Tagen",
  "No new bests of the last # months in # days": "Keine neuen Bestleistungen der letzten # Monate in # Tagen",
  "# best of the last # months": "# Bestleistung der letzten # Monate",
  "# bests of the last # months": "# Bestleistungen der letzten # Monate",
  "# new best": "# neue Bestleistung",
  "# new bests": "# neue Bestleistungen",
  "Modelled FTP # W (# W/kg), sprinter": "Modellierter FTP # W (# W/kg), Sprinter",
  "Modelled FTP # W (# W/kg), pursuiter": "Modellierter FTP # W (# W/kg), Verfolger",
  "Modelled FTP # W (# W/kg), time trialist": "Modellierter FTP # W (# W/kg), Zeitfahrer",
  "Modelled FTP # W (# W/kg), all-rounder": "Modellierter FTP # W (# W/kg), Allrounder",
  "Modelled FTP # W, sprinter": "Modellierter FTP # W, Sprinter",
  "Modelled FTP # W, pursuiter": "Modellierter FTP # W, Verfolger",
  "Modelled FTP # W, time trialist": "Modellierter FTP # W, Zeitfahrer",
  "Modelled FTP # W, all-rounder": "Modellierter FTP # W, Allrounder",
  "# new best in # days": "# neue Bestleistung in # Tagen",
  "# new bests in # days": "# neue Bestleistungen in # Tagen",
  "Sprint (# s)": "Sprint (# s)",
  "Anaerobic (# min)": "Anaerob (# min)",
  "Anaerobic (# min #)": "Anaerob (# min #)",
  "VO#max (# min)": "VO#max (# min)",
  "Threshold (FTP)": "Schwelle (FTP)",
  "Sprinter": "Sprinter",
  "Pursuiter": "Verfolger",
  "Time trialist": "Zeitfahrer",
  "All-rounder": "Allrounder",
  "Your short, explosive power stands out against your endurance power": "Deine kurze, explosive Leistung sticht gegenüber deiner Ausdauerleistung hervor",
  "You are strongest in hard efforts of one to five minutes": "Du bist bei harten Belastungen von ein bis fünf Minuten am stärksten",
  "Your sustained power is your strongest point; short sprints are relatively weaker": "Deine Dauerleistung ist deine stärkste Seite; kurze Sprints sind vergleichsweise schwächer",
  "Your profile is balanced: no duration stands out": "Dein Profil ist ausgewogen: Keine Dauer sticht hervor",
  "Untrained": "Untrainiert",
  "Fair": "Ausreichend",
  "Moderate": "Mäßig",
  "Good": "Gut",
  "Very good": "Sehr gut",
  "Excellent": "Ausgezeichnet",
  "Exceptional": "Außergewöhnlich",
  "World class": "Weltklasse",
  "Strength": "Stärke",
  "Limiter": "Schwäche",
  "sprint (# s)": "Sprint (# s)",
  "one-minute efforts such as short climbs and attacks": "Ein-Minuten-Belastungen wie kurze Anstiege und Angriffe",
  "hard five-minute efforts (VO#max)": "harte Fünf-Minuten-Belastungen (VO#max)",
  "threshold": "Schwelle",
  "the power you can hold for about an hour": "die Leistung, die du etwa eine Stunde halten kannst",
  "rated untrained at # W/kg": "als untrainiert bewertet bei # W/kg",
  "rated fair at # W/kg": "als ausreichend bewertet bei # W/kg",
  "rated moderate at # W/kg": "als mäßig bewertet bei # W/kg",
  "rated good at # W/kg": "als gut bewertet bei # W/kg",
  "rated very good at # W/kg": "als sehr gut bewertet bei # W/kg",
  "rated excellent at # W/kg": "als ausgezeichnet bewertet bei # W/kg",
  "rated exceptional at # W/kg": "als außergewöhnlich bewertet bei # W/kg",
  "rated world class at # W/kg": "als Weltklasse bewertet bei # W/kg",
  "Strength: fatigue resistance. After # kJ you keep #% of your # min power": "Stärke: Ermüdungsresistenz. Nach # kJ behältst du #% deiner #-min-Leistung",
  "Strength: fatigue resistance. After # kJ you keep #% of your # s power": "Stärke: Ermüdungsresistenz. Nach # kJ behältst du #% deiner #-s-Leistung",
  "Limiter: fatigue resistance. After # kJ your # min power drops to #%. Long rides with efforts late build it": "Schwäche: Ermüdungsresistenz. Nach # kJ sinkt deine #-min-Leistung auf #%. Lange Fahrten mit späten Belastungen bauen sie auf",
  "Limiter: fatigue resistance. After # kJ your # s power drops to #%. Long rides with efforts late build it": "Schwäche: Ermüdungsresistenz. Nach # kJ sinkt deine #-s-Leistung auf #%. Lange Fahrten mit späten Belastungen bauen sie auf",
  "After # kJ you still hold #% of your best # min power": "Nach # kJ hältst du noch #% deiner besten #-min-Leistung",
  "After # kJ you hold #% of your best # min power": "Nach # kJ hältst du #% deiner besten #-min-Leistung",
  "After # kJ you hold #% of your best # s power": "Nach # kJ hältst du #% deiner besten #-s-Leistung",
  "Steady against the 90 days before": "Stabil gegenüber den 90 Tagen davor",
  "No ride in this window went past # kJ with power": "In diesem Zeitraum ging keine Fahrt mit Leistung über # kJ",
  "Add your weight (Apple Health or settings) to see W/kg": "Trag dein Gewicht ein (Apple Health oder Einstellungen), um W/kg zu sehen",
  "Needs a # s, # min and # min effort and an FTP in this window": "Braucht eine Belastung über # s, # min und # min und einen FTP in diesem Zeitraum",
  "No rides with a power meter yet": "Noch keine Fahrten mit Leistungsmesser",
  "No rides with power in last # days": "Keine Fahrten mit Leistung in den letzten # Tagen",
  "No rides with power in this season": "Keine Fahrten mit Leistung in dieser Saison",
  "No rides with power in this year": "Keine Fahrten mit Leistung in diesem Jahr",
  "No rides with power in last year": "Keine Fahrten mit Leistung im letzten Jahr",
  "No rides with power in all time": "Keine Fahrten mit Leistung",
  "No rides with power in custom range": "Keine Fahrten mit Leistung im eigenen Zeitraum",
  "No road rides with power in last # days": "Keine Straßenfahrten mit Leistung in den letzten # Tagen",
  "No gravel rides with power in last # days": "Keine Gravel-Fahrten mit Leistung in den letzten # Tagen",
  "No mtb rides with power in last # days": "Keine MTB-Fahrten mit Leistung in den letzten # Tagen",
  "No indoor rides with power in last # days": "Keine Indoor-Fahrten mit Leistung in den letzten # Tagen",
  "# ride with power in last # days": "# Fahrt mit Leistung in den letzten # Tagen",
  "# rides with power in this season": "# Fahrten mit Leistung in dieser Saison",
  "# rides with power in this year": "# Fahrten mit Leistung in diesem Jahr",
  "# rides with power in last year": "# Fahrten mit Leistung im letzten Jahr",
  "# rides with power in all time": "# Fahrten mit Leistung",
  "# rides with power in custom range": "# Fahrten mit Leistung im eigenen Zeitraum",
  "Dec #": "Dez #",
  "Jan #": "Jan #",
  "Feb #": "Feb #",
  "Mar #": "Mär #",
  "Apr #": "Apr #",
  "May #": "Mai #",
  "Jun #": "Jun #",
  "Jul #": "Jul #",
  "Aug #": "Aug #",
  "Sep #": "Sep #",
  "Oct #": "Okt #",
  "Nov #": "Nov #",
  "# min #": "# min #",
  "Last # days": "Letzte # Tage",
  "anaerobic reserve": "anaerobe Reserve",
  "critical power": "kritische Leistung",
  "threshold power": "Schwellenleistung",
  "No target yet": "Noch kein Ziel",
  "Hard mixed ride": "Harte gemischte Fahrt",
  "only # day of HRV so far, about # are needed for your personal normal range": "bisher nur # Tag HRV, etwa # werden für deinen persönlichen Normalbereich gebraucht",
  "less deep and REM sleep than your usual #%": "weniger Tief- und REM-Schlaf als dein Üblicher von #%",
  "Less deep and REM sleep than your usual #%": "Weniger Tief- und REM-Schlaf als dein Üblicher von #%",
  "more time awake than usual": "mehr Wachzeit als üblich",
  "More time awake than usual": "Mehr Wachzeit als üblich",
  "Latest data is from yesterday": "Die neuesten Daten sind von gestern",
  "but higher over the last # days": "aber höher in den letzten # Tagen",
  "load spike against the last # weeks": "Lastspitze gegenüber den letzten # Wochen",
  "no high-intensity stimulus": "kein hochintensiver Reiz",
  "little contrast between hard and easy days": "wenig Kontrast zwischen harten und lockeren Tagen",
  "Active commute, counted as light load (TSS #)": "Aktiver Arbeitsweg, als leichte Last gezählt (TSS #)",
  "Clean aerobic session: #% in Z#–Z#": "Saubere aerobe Einheit: #% in Z#–Z#",
  "Only # min in Z#+; aim for #–# min per VO#max session": "Nur # min in Z#+; peile #–# min pro VO#max-Einheit an",
  "Only # min in Z#–Z#; #–# min of work is the usual target for this session type": "Nur # min in Z#–Z#; #–# min Arbeit sind das übliche Ziel für diese Einheitenart",
  "# min in Z#+ and # min in Z# from surges and climbs (VI #)": "# min in Z#+ und # min in Z# durch Antritte und Anstiege (VI #)",
  "Counts as a hard day, but it does not replace structured intervals": "Zählt als harter Tag, ersetzt aber keine strukturierten Intervalle",
  "Neither real Z# nor structured intervals: decide which one the ride is meant to be": "Weder echtes Z# noch strukturierte Intervalle: Entscheide, was die Fahrt sein soll",
  "No power or heart rate: load estimated from duration": "Keine Leistung oder Herzfrequenz: Last aus der Dauer geschätzt",
  "Uneven pacing (VI #): surges and coasting make a Z# ride less effective": "Ungleichmäßiges Tempo (VI #): Antritte und Rollen machen eine Z#-Fahrt weniger wirksam",
  "Efficiency factor #, +#% vs your #-week indoor steady-ride norm: aerobic fitness showing": "Effizienzfaktor #, +#% gegenüber deiner #-Wochen-Norm für gleichmäßige Fahrten drinnen: die aerobe Fitness zeigt sich",
  "Efficiency factor #, −#% vs your #-week outdoor steady-ride norm: fatigue, heat or HR drift?": "Effizienzfaktor #, −#% gegenüber deiner #-Wochen-Norm für gleichmäßige Fahrten im Freien: Müdigkeit, Hitze oder HF-Drift?",
  "Efficiency factor #, −#% vs your #-week indoor steady-ride norm: fatigue, heat or HR drift?": "Effizienzfaktor #, −#% gegenüber deiner #-Wochen-Norm für gleichmäßige Fahrten drinnen: Müdigkeit, Hitze oder HF-Drift?",
  "Efficiency factor #, +#% vs your norm: fatigue, heat or HR drift?": "Effizienzfaktor #, +#% gegenüber deiner Norm: Müdigkeit, Hitze oder HF-Drift?",
  "Efficiency factor #, −#% vs your norm: fatigue, heat or HR drift?": "Effizienzfaktor #, −#% gegenüber deiner Norm: Müdigkeit, Hitze oder HF-Drift?",
  "No heart rate recorded: efficiency checks unavailable": "Keine Herzfrequenz aufgezeichnet: Effizienzprüfungen nicht verfügbar",
  "today": "heute",
  "yesterday": "gestern",
  "a while ago": "vor einiger Zeit",
  "estimated from heart rate": "aus der Herzfrequenz geschätzt",
  "#% of max HR": "#% der max. HF",
  "89% of max HR": "89% der max. HF",
  "heart-rate mode": "Herzfrequenz-Modus",
  "peak week before a race": "Spitzenwoche vor einem Rennen",
  "you are unwell": "du bist krank",
  "Steady tempo with short surges, like closing gaps in a group on gravel": "Gleichmäßiges Tempo mit kurzen Antritten, wie beim Schließen von Lücken in einer Gruppe auf Gravel",
  "Tempo with surges": "Tempo mit Antritten",
  "# × # s with sprints": "# × # s mit Sprints",
  "# × # s tempo with surges": "# × # s Tempo mit Antritten",
  "# × # min tempo with surges": "# × # min Tempo mit Antritten",
  "# × # s with bursts": "# × # s mit Spurts",
  "# × # min with bursts": "# × # min mit Spurts",
  "by feel: heart rate lags on efforts this short": "nach Gefühl: Die Herzfrequenz hinkt bei so kurzen Belastungen hinterher",
  "Let heart rate settle into the range over the first few minutes": "Lass die Herzfrequenz sich in den ersten Minuten im Bereich einpendeln",
  "very hard (RPE #)": "sehr hart (RPE #)",
  "by feel (RPE # on the surges)": "nach Gefühl (RPE # bei den Antritten)",
  "Go by feel: heart rate can't follow # s efforts": "Fahr nach Gefühl: Die Herzfrequenz kann # s langen Belastungen nicht folgen",
  "Short version to fit your # min: same intensity, fewer reps": "Kurze Version für deine # min: gleiche Intensität, weniger Wiederholungen",
  "Only # min: too short for the VO#max intervals, so steady Z# instead": "Nur # min: zu kurz für die VO#max-Intervalle, deshalb stattdessen gleichmäßig Z#",
  "Only # min: too short for the threshold intervals, so steady Z# instead": "Nur # min: zu kurz für die Schwellenintervalle, deshalb stattdessen gleichmäßig Z#",
  "Only # min: too short for the sweet spot, so steady Z# instead": "Nur # min: zu kurz für den Sweet Spot, deshalb stattdessen gleichmäßig Z#",
  "Only # min: too short for the anaerobic intervals, so steady Z# instead": "Nur # min: zu kurz für die anaeroben Intervalle, deshalb stattdessen gleichmäßig Z#",
  "Only # min today: rest, or use the time for core work": "Heute nur # min: Ruhe, oder nutze die Zeit für Core-Training",
  "Moved from § # µ": "Verschoben von § # µ",
  "Stay in the lower half of the range: your last two threshold intervals sessions (§ # µ, § # µ) fell short of the plan (# of # intervals, then # of # intervals, below target power). Rebuild from there": "Bleib in der unteren Hälfte des Bereichs: Deine letzten beiden Schwellenintervall-Einheiten (§ # µ, § # µ) blieben hinter dem Plan zurück (# von # Intervallen, dann # von # Intervallen, unter der Zielleistung). Baue von dort aus wieder auf",
  "Ease off a little and stay in the lower half of the range: #–# W": "Nimm etwas raus und bleib in der unteren Hälfte des Bereichs: #–# W",
  "Ease off a little and stay in the lower half of the range: #–# bpm": "Nimm etwas raus und bleib in der unteren Hälfte des Bereichs: #–# bpm",
  "Aim for the upper half of the range this time: #–# W": "Peile diesmal die obere Hälfte des Bereichs an: #–# W",
  "Aim for the upper half of the range this time: #–# bpm": "Peile diesmal die obere Hälfte des Bereichs an: #–# bpm",
  "Same targets as last time (#–# W); focus on finishing every rep": "Dieselben Ziele wie beim letzten Mal (#–# W); konzentrier dich darauf, jede Wiederholung zu Ende zu bringen",
  "Same targets as last time (#–# bpm); focus on finishing every rep": "Dieselben Ziele wie beim letzten Mal (#–# bpm); konzentrier dich darauf, jede Wiederholung zu Ende zu bringen",
  "Your FTP of # W is uncertain: a 20-minute test would help, but it didn't fit this week": "Dein FTP von # W ist unsicher: Ein 20-Minuten-Test würde helfen, passte aber nicht in diese Woche",
  "Easy share is low": "Anteil locker ist niedrig",
  "Little hard-easy contrast": "Wenig Kontrast zwischen hart und locker",
  "Your easy-week request is not applied: this week is already easy": "Dein Wunsch nach einer lockeren Woche wird nicht umgesetzt: Diese Woche ist schon locker",
  "You prefer power, but there is no FTP yet (no rides with a power meter): heart-rate targets until there is": "Du bevorzugst Leistung, aber es gibt noch keinen FTP (keine Fahrten mit Leistungsmesser): Ziele nach Herzfrequenz, bis es einen gibt",
  "You prefer power, but there were no rides with power in the last # days: FTP # W may be out of date": "Du bevorzugst Leistung, aber in den letzten # Tagen gab es keine Fahrten mit Leistung: Der FTP von # W ist möglicherweise veraltet",
  "# min ridden": "# min gefahren",
  "# h # ridden": "# h # gefahren",
  "Eat well and rest up": "Iss gut und ruh dich aus",
  "Training done": "Training erledigt",
  "A falling resting heart rate often goes with better fitness or good recovery": "Ein sinkender Ruhepuls geht oft mit besserer Fitness oder guter Erholung einher",
  "Weight also moves your power-to-weight and the cycling VO#max estimate": "Das Gewicht verändert auch dein Leistungsgewicht und die Radsport-VO#max-Schätzung",
  "VO#max estimates move slowly and depend on the workouts they are based on: watch the trend over months, not single values": "VO#max-Schätzungen ändern sich langsam und hängen von den zugrunde liegenden Einheiten ab: Beobachte den Trend über Monate, nicht einzelne Werte",
  "A rising VO#max estimate fits with your fitness building": "Eine steigende VO#max-Schätzung passt zu deinem Fitnessaufbau",
  "This reverses the longer trend": "Das kehrt den längeren Trend um",
  "About the same as a year ago (# ms)": "Etwa so wie vor einem Jahr (# ms)",
  "About the same as a year ago (# bpm)": "Etwa so wie vor einem Jahr (# bpm)",
  "About the same as a year ago (# kg)": "Etwa so wie vor einem Jahr (# kg)",
  "About the same as a year ago (# ml/kg/min)": "Etwa so wie vor einem Jahr (# ml/kg/min)",
  "Weight is steady at # kg": "Das Gewicht ist stabil bei # kg",
  "Weight is steady at # kg, inside your usual range of #–# kg": "Das Gewicht ist stabil bei # kg, innerhalb deines üblichen Bereichs von #–# kg",
  "Weight is steady at # kg, a little above your usual range of #–# kg, but not a clear change yet": "Das Gewicht ist stabil bei # kg, etwas über deinem üblichen Bereich von #–# kg, aber noch keine klare Veränderung",
  "Weight is steady at # kg, a little below your usual range of #–# kg, but not a clear change yet": "Das Gewicht ist stabil bei # kg, etwas unter deinem üblichen Bereich von #–# kg, aber noch keine klare Veränderung",
  "VO#max is steady at # ml/kg/min": "Die VO#max ist stabil bei # ml/kg/min",
  "VO#max is steady at # ml/kg/min, inside your usual range of #–# ml/kg/min": "Die VO#max ist stabil bei # ml/kg/min, innerhalb deines üblichen Bereichs von #–# ml/kg/min",
  "VO#max is steady at # ml/kg/min, a little above your usual range of #–# ml/kg/min, but not a clear change yet": "Die VO#max ist stabil bei # ml/kg/min, etwas über deinem üblichen Bereich von #–# ml/kg/min, aber noch keine klare Veränderung",
  "VO#max is steady at # ml/kg/min, a little below your usual range of #–# ml/kg/min, but not a clear change yet": "Die VO#max ist stabil bei # ml/kg/min, etwas unter deinem üblichen Bereich von #–# ml/kg/min, aber noch keine klare Veränderung",
  "No recent VO#max readings (the last one is from § # µ)": "Keine aktuellen VO#max-Messungen (die letzte ist vom § # µ)",
  "Weight": "Gewicht",
  "VO#max": "VO#max",
  "Health Coach": "Health Coach",
  "Start near target, pace evenly, empty the tank in the last # min": "Starte nahe am Ziel, teile gleichmäßig ein, gib in den letzten # min alles",
  "RPE #-#; HR above # bpm by the end of each rep": "RPE #-#; HF über # bpm am Ende jeder Wiederholung",
  "Very hard (RPE #), go by feel": "Sehr hart (RPE #), nach Gefühl fahren",
  "Low cadence #-# rpm, seated": "Niedrige Trittfrequenz #-# U/min, sitzend",
  "Hard surge (RPE #)": "Harter Antritt (RPE #)",
  "Sprint, then settle": "Sprint, dann einpendeln",
  "Surge, then settle": "Antritt, dann einpendeln",
  "Hard burst, then settle": "Harter Spurt, dann einpendeln",
  "Long endurance": "Lange Grundlage",
  "Build to race effort (RPE #-#)": "Steigern bis zur Renn-Intensität (RPE #-#)",
  "(main set reduced for readiness)": "(Hauptteil wegen der Bereitschaft verkürzt)",
  "# days to go": "noch # Tage",
  "A hilly course: steady up the climbs, never a sprint at the bottom": "Ein hügeliger Kurs: gleichmäßig die Anstiege hinauf, nie ein Sprint am Fuß",
  "The first # min should feel too easy. That is on purpose": "Die ersten # min sollten sich zu leicht anfühlen. Das ist Absicht",
  "#–# g carbs per kg body weight, low in fibre": "#–# g Kohlenhydrate pro kg Körpergewicht, ballaststoffarm",
  "# days before: #–# g carbs per kg body weight, low in fibre": "# Tage vorher: #–# g Kohlenhydrate pro kg Körpergewicht, ballaststoffarm",
  "Normal carb-rich meal #–# h before": "Normale, kohlenhydratreiche Mahlzeit #–# h vorher",
  "light kit, sunscreen, spare bottle": "leichte Kleidung, Sonnencreme, Ersatzflasche",
  "warm layers, gloves, arm warmers": "warme Schichten, Handschuhe, Armlinge",
  "rain jacket, spare gloves": "Regenjacke, Ersatzhandschuhe",
  "kit for the forecast, helmet, shoes, number": "Kleidung passend zur Vorhersage, Helm, Schuhe, Startnummer",
  "#–# min easy, then # × # min building to #–# W, #–# min easy between": "#–# min locker, dann # × # min Steigerung bis #–# W, dazwischen #–# min locker",
  "#–# min easy, then # × # min building to race effort, #–# min easy between": "#–# min locker, dann # × # min Steigerung bis zur Renn-Intensität, dazwischen #–# min locker",
  "# min easy, then # × # min building to race effort, # × # s sprints": "# min locker, dann # × # min Steigerung bis zur Renn-Intensität, # × # s Sprints",
  "A few sips of sports drink before the start": "Ein paar Schlucke Sportgetränk vor dem Start",
  "Skipped as you asked: rest day": "Wie gewünscht übersprungen: Ruhetag",
  "§ # µ: skipped as you asked": "§ # µ: wie gewünscht übersprungen",
  "Moved here from today because you felt off": "Von heute hierher verschoben, weil du dich nicht gut gefühlt hast",
  "The weekly load target is already reached: only easy days from here": "Das Wochen-Lastziel ist schon erreicht: ab hier nur noch lockere Tage",
  "Races and the days around them stay as they are": "Rennen und die Tage drumherum bleiben, wie sie sind",
  "Go: gravel day": "Los: Gravel-Tag",
  "Go: short gravel day": "Los: kurzer Gravel-Tag",
  "Go: anaerobic day": "Los: anaerober Tag",
  "Go: short anaerobic day": "Los: kurzer anaerober Tag",
  "Go: tempo with surges day": "Los: Tag mit Tempo und Antritten",
  "Go: sweet spot with sprints day": "Los: Sweet-Spot-Tag mit Sprints",
  "HR by feel": "HF nach Gefühl",
  "it lags on # s efforts": "sie hinkt bei #-s-Belastungen hinterher",
  "Long ride moved here to make room for the gravel surges #/# on § # µ": "Lange Fahrt hierher verschoben, um Platz für die Gravel-Antritte #/# am § # µ zu schaffen",
  "Long ride moved to § # µ to make room for the gravel surges #/#": "Lange Fahrt auf § # µ verschoben, um Platz für die Gravel-Antritte #/# zu schaffen",
  "No gravel surges #/# ridden on § # µ or the day after": "Keine Gravel-Antritte #/# am § # µ oder am Tag danach gefahren",
  "Long ride moved here to make room for the anaerobic intervals on § # µ": "Lange Fahrt hierher verschoben, um Platz für die anaeroben Intervalle am § # µ zu schaffen",
  "Long ride moved to § # µ to make room for the anaerobic intervals": "Lange Fahrt auf § # µ verschoben, um Platz für die anaeroben Intervalle zu schaffen",
  "No anaerobic intervals ridden on § # µ or the day after": "Keine anaeroben Intervalle am § # µ oder am Tag danach gefahren",
  "Long ride moved here to make room for the sweet spot with sprints on § # µ": "Lange Fahrt hierher verschoben, um Platz für den Sweet Spot mit Sprints am § # µ zu schaffen",
  "Long ride moved to § # µ to make room for the sweet spot with sprints": "Lange Fahrt auf § # µ verschoben, um Platz für den Sweet Spot mit Sprints zu schaffen",
  "No sweet spot with sprints ridden on § # µ or the day after": "Kein Sweet Spot mit Sprints am § # µ oder am Tag danach gefahren",
  "Long ride moved here to make room for the tempo with surges on § # µ": "Lange Fahrt hierher verschoben, um Platz für das Tempo mit Antritten am § # µ zu schaffen",
  "Long ride moved to § # µ to make room for the tempo with surges": "Lange Fahrt auf § # µ verschoben, um Platz für das Tempo mit Antritten zu schaffen",
  "No tempo with surges ridden on § # µ or the day after": "Kein Tempo mit Antritten am § # µ oder am Tag danach gefahren",
  "Long ride moved here to make room for the anaerobic intervals (short) on § # µ": "Lange Fahrt hierher verschoben, um Platz für die anaeroben Intervalle (kurz) am § # µ zu schaffen",
  "No anaerobic intervals (short) ridden on § # µ or the day after": "Keine anaeroben Intervalle (kurz) am § # µ oder am Tag danach gefahren",
  "No gravel surges #/# (short) ridden on § # µ or the day after": "Keine Gravel-Antritte #/# (kurz) am § # µ oder am Tag danach gefahren",
  "No sweet spot with sprints (short) ridden on § # µ or the day after": "Kein Sweet Spot mit Sprints (kurz) am § # µ oder am Tag danach gefahren",
  "No room left for the Anaerobic intervals without stacking hard days": "Kein Platz mehr für die anaeroben Intervalle, ohne harte Tage zu stapeln",
  "No room left for the Gravel surges #/# without stacking hard days": "Kein Platz mehr für die Gravel-Antritte #/#, ohne harte Tage zu stapeln",
  "No room left for the Sweet spot with sprints without stacking hard days": "Kein Platz mehr für den Sweet Spot mit Sprints, ohne harte Tage zu stapeln",
  "No room left for the Tempo with surges without stacking hard days": "Kein Platz mehr für das Tempo mit Antritten, ohne harte Tage zu stapeln",
  "No room left for the Threshold intervals and Anaerobic intervals without stacking hard days": "Kein Platz mehr für die Schwellenintervalle und die anaeroben Intervalle, ohne harte Tage zu stapeln",
  "No room left for the VO#max intervals and Anaerobic intervals without stacking hard days": "Kein Platz mehr für die VO#max-Intervalle und die anaeroben Intervalle, ohne harte Tage zu stapeln",
  "No room left for the Gravel surges #/# and Sweet spot without stacking hard days": "Kein Platz mehr für die Gravel-Antritte #/# und den Sweet Spot, ohne harte Tage zu stapeln",
  "The Threshold intervals and VO#max intervals didn't fit around your available time without stacking hard days": "Die Schwellenintervalle und VO#max-Intervalle passten nicht in deine verfügbare Zeit, ohne harte Tage zu stapeln",
  "The Threshold intervals didn't fit around your available time without stacking hard days": "Die Schwellenintervalle passten nicht in deine verfügbare Zeit, ohne harte Tage zu stapeln",
  "The Sweet spot didn't fit around your available time without stacking hard days": "Der Sweet Spot passte nicht in deine verfügbare Zeit, ohne harte Tage zu stapeln",
  "The Threshold intervals and Sweet spot didn't fit around your available time without stacking hard days": "Die Schwellenintervalle und der Sweet Spot passten nicht in deine verfügbare Zeit, ohne harte Tage zu stapeln",
  "The VO#max intervals and Sweet spot didn't fit around your available time without stacking hard days": "Die VO#max-Intervalle und der Sweet Spot passten nicht in deine verfügbare Zeit, ohne harte Tage zu stapeln",
  "The Threshold intervals and VO#max intervals and Sweet spot didn't fit around your available time without stacking hard days": "Die Schwellenintervalle, VO#max-Intervalle und der Sweet Spot passten nicht in deine verfügbare Zeit, ohne harte Tage zu stapeln",
  "The Anaerobic intervals didn't fit around your available time without stacking hard days": "Die anaeroben Intervalle passten nicht in deine verfügbare Zeit, ohne harte Tage zu stapeln",
  "The Low-cadence torque didn't fit around your available time without stacking hard days": "Das Kraft-Training bei niedriger Trittfrequenz passte nicht in deine verfügbare Zeit, ohne harte Tage zu stapeln",
  "The Gravel surges #/# didn't fit around your available time without stacking hard days": "Die Gravel-Antritte #/# passten nicht in deine verfügbare Zeit, ohne harte Tage zu stapeln",
  "Your fatigue resistance is fair (after # kJ you hold #% of your best #-min power), so the #/#s and the long ride's late efforts come first": "Deine Ermüdungsresistenz ist mittel (nach # kJ hältst du #% deiner besten #-min-Leistung), deshalb kommen die #/#-s-Intervalle und die späten Belastungen der langen Fahrt zuerst",
  "Your fatigue resistance is fair (after # kJ you hold #% of your best #-min power), so the #/#s and the long ride's late efforts come first": "Deine Ermüdungsresistenz ist mittel (nach # kJ hältst du #% deiner besten #-min-Leistung), deshalb kommen die #/#-s-Intervalle und die späten Belastungen der langen Fahrt zuerst",
  "No VO#max session on § # µ": "Keine VO#max-Einheit am § # µ",
  "No threshold session on § # µ": "Keine Schwelleneinheit am § # µ",
  "No sweet spot session on § # µ": "Keine Sweet-Spot-Einheit am § # µ",
  "No anaerobic session on § # µ": "Keine anaerobe Einheit am § # µ",
  "No gravel session on § # µ": "Keine Gravel-Einheit am § # µ",
  "No key session on § # µ": "Keine Schlüsseleinheit am § # µ",
  "Anaerobic intervals (short)": "Anaerobe Intervalle (kurz)",
  "Fitted to your # h this week": "An deine # h diese Woche angepasst",
  "Fitted to your # h": "An deine # h angepasst",
  "Fitted to your # min this week": "An deine # min diese Woche angepasst",
  "Fitted to your # min": "An deine # min angepasst",
  "shorter endurance rides": "kürzere Grundlagenfahrten",
  "no ride on ¦": "keine Fahrt am ¦",
  "no ride on §": "keine Fahrt am §",
  "short key sessions": "kurze Schlüsseleinheiten",
  "a shorter long ride": "eine kürzere lange Fahrt",
  "one key session dropped": "eine Schlüsseleinheit gestrichen",
  "holiday": "Urlaub",
  "travel": "Reise",
  "ill": "krank",
  "blocked": "gesperrt",
  "Holiday": "Urlaub",
  "Travel": "Reise",
  "Ill": "Krank",
  "Blocked": "Gesperrt",
  "MTB": "MTB",
  "Test": "Test",
  "too much grey-zone riding (#% in Z#)": "zu viel Fahren in der grauen Zone (#% in Z#)",
  "**Maintain week**": "**Erhaltungswoche**",
  "**Maintain week**: the training load alone would allow a build, but your recovery trends have drifted the wrong way together": "**Erhaltungswoche**: Die Trainingslast allein würde einen Aufbau erlauben, aber deine Erholungstrends sind gemeinsam in die falsche Richtung gedriftet",
  "the training load alone would allow a build, but your recovery markers on Monday were low": "die Trainingslast allein würde einen Aufbau erlauben, aber deine Erholungswerte waren am Montag niedrig",
  "Hold the load steady this week": "Halte die Last diese Woche stabil",
  "Recovery markers on Monday were low as well": "Auch die Erholungswerte waren am Montag niedrig",
  "Maintain week: the training load alone would allow a build, but your recovery trends have drifted the wrong way together": "Erhaltungswoche: Die Trainingslast allein würde einen Aufbau erlauben, aber deine Erholungstrends sind gemeinsam in die falsche Richtung gedriftet",
  "Your last hard effort was today": "Deine letzte harte Belastung war heute",
  "Your last hard effort was yesterday": "Deine letzte harte Belastung war gestern",
  "Your last hard effort was # days ago": "Deine letzte harte Belastung war vor # Tagen",
  "Your last hard effort was # weeks ago": "Deine letzte harte Belastung war vor # Wochen",
  "Your FTP is a guess": "Dein FTP ist geschätzt",
  "Reliable: # hard efforts in the last # weeks, the latest today": "Verlässlich: # harte Belastungen in den letzten # Wochen, die letzte heute",
  "Reliable: # hard efforts in the last # weeks, the latest yesterday": "Verlässlich: # harte Belastungen in den letzten # Wochen, die letzte gestern",
  "Reliable: # hard efforts in the last # weeks, the latest # weeks ago": "Verlässlich: # harte Belastungen in den letzten # Wochen, die letzte vor # Wochen",
  "Reliable: # hard efforts in the last # weeks, the latest # months ago": "Verlässlich: # harte Belastungen in den letzten # Wochen, die letzte vor # Monaten",
  "Fairly reliable: the latest hard effort was today": "Ziemlich verlässlich: Die letzte harte Belastung war heute",
  "Fairly reliable: the latest hard effort was yesterday": "Ziemlich verlässlich: Die letzte harte Belastung war gestern",
  "Fairly reliable: the latest hard effort was # days ago": "Ziemlich verlässlich: Die letzte harte Belastung war vor # Tagen",
  "Fairly reliable: the latest hard effort was # months ago": "Ziemlich verlässlich: Die letzte harte Belastung war vor # Monaten",
  "Uncertain: your last hard effort was # weeks ago, so the estimate has been lowered by #%": "Unsicher: Deine letzte harte Belastung liegt # Wochen zurück, daher wurde die Schätzung um #% gesenkt",
  "Uncertain: your last hard effort was # days ago, so the estimate has been lowered by #%": "Unsicher: Deine letzte harte Belastung liegt # Tage zurück, daher wurde die Schätzung um #% gesenkt",
  "Uncertain: your last hard effort was # weeks ago": "Unsicher: Deine letzte harte Belastung liegt # Wochen zurück",
  "Uncertain: your last hard effort was # months ago": "Unsicher: Deine letzte harte Belastung liegt # Monate zurück",
  "last hard effort # weeks ago": "letzte harte Belastung vor # Wochen",
  "last hard effort # days ago": "letzte harte Belastung vor # Tagen",
  "last hard effort yesterday": "letzte harte Belastung gestern",
  "last hard effort today": "letzte harte Belastung heute",
  "last hard effort a while ago": "letzte harte Belastung vor einiger Zeit",
  "# hard effort in # weeks": "# harte Belastung in # Wochen",
  "Readiness is low": "Die Bereitschaft ist niedrig",
  "Readiness is reduced": "Die Bereitschaft ist reduziert",
  "Readiness looks low": "Die Bereitschaft wirkt niedrig",
  "Readiness looks reduced": "Die Bereitschaft wirkt reduziert",
  "You feel great, but your recovery markers are low": "Du fühlst dich großartig, aber deine Erholungswerte sind niedrig",
  "You feel great, but your recovery markers are reduced": "Du fühlst dich großartig, aber deine Erholungswerte sind reduziert",
  "You feel good, but your recovery markers are low": "Du fühlst dich gut, aber deine Erholungswerte sind niedrig",
  "You feel good, but your recovery markers are reduced": "Du fühlst dich gut, aber deine Erholungswerte sind reduziert",
  "You feel off and your recovery markers are down": "Du fühlst dich nicht gut und deine Erholungswerte sind niedrig",
  "You feel worse than usual and your recovery markers are down": "Du fühlst dich schlechter als sonst und deine Erholungswerte sind niedrig",
  "You have heavy legs and are stressed and your recovery markers are down": "Du hast schwere Beine, bist gestresst und deine Erholungswerte sind niedrig",
  "Today: you feel good, but your recovery markers are low": "Heute: Du fühlst dich gut, aber deine Erholungswerte sind niedrig",
  "Today: you feel great, but your recovery markers are reduced": "Heute: Du fühlst dich großartig, aber deine Erholungswerte sind reduziert",
  "Today: you said you feel off": "Heute: Du hast gesagt, dass du dich nicht gut fühlst",
  "Today: you said you have heavy legs": "Heute: Du hast gesagt, dass du schwere Beine hast",
  "Today: you said you are stressed": "Heute: Du hast gesagt, dass du gestresst bist",
  "You said you have heavy legs and are stressed": "Du hast gesagt, dass du schwere Beine hast und gestresst bist",
  "You said you have heavy legs": "Du hast gesagt, dass du schwere Beine hast",
  "You said you are stressed": "Du hast gesagt, dass du gestresst bist",
  "have heavy legs": "hast schwere Beine",
  "are stressed": "bist gestresst",
  "felt moderate": "fühlte sich mäßig an",
  "felt hard": "fühlte sich hart an",
  "felt very hard": "fühlte sich sehr hart an",
  "was too hard to finish": "war zu hart zum Durchhalten",
  "Your strength session on § # µ felt very hard: the next one is a step easier": "Deine Krafteinheit am § # µ fühlte sich sehr hart an: Die nächste ist eine Stufe leichter",
  "Your strength session on § # µ felt moderate: the next one is a step harder": "Deine Krafteinheit am § # µ fühlte sich mäßig an: Die nächste ist eine Stufe härter",
  "race week or taper": "Rennwoche oder Tapering",
  "recovery week": "Erholungswoche",
  "a race is close": "ein Rennen steht nah bevor",
  "Only # min in Z#+; aim for 15–20 min per VO#max session": "Nur # min in Z#+; peile 15–20 min pro VO#max-Einheit an",
  "Aerobic base first: steady endurance volume and long rides; race-specific work starts about # weeks out": "Zuerst die aerobe Basis: gleichmäßiger Grundlagenumfang und lange Fahrten; die rennspezifische Arbeit beginnt etwa # Wochen vorher",
  "Keep endurance rides under # W": "Halte Grundlagenfahrten unter # W",
  "Keep endurance rides under # bpm": "Halte Grundlagenfahrten unter # bpm",
  "Keep easy days under # W": "Halte lockere Tage unter # W",
  "#% of the ride over # W": "#% der Fahrt über # W",
  "the intensity factor was # while easy rides stay below #": "der Intensitätsfaktor lag bei #, während lockere Fahrten unter # bleiben",
  "the average heart rate was # bpm while easy rides stay below # bpm": "die Herzfrequenz lag im Schnitt bei # bpm, während lockere Fahrten unter # bpm bleiben",
  "average heart rate # bpm": "Herzfrequenz im Schnitt # bpm",
  "# of # min in the target range": "# von # min im Zielbereich",
  "rain (# mm even in the best # h window)": "Regen (# mm selbst im besten #-h-Fenster)",
  "§ # µ: endurance suggested indoors (rain (# mm even in the best # h window))": "§ # µ: Grundlage drinnen empfohlen (Regen (# mm selbst im besten #-h-Fenster))",
  "§ # µ: long endurance ride suggested indoors (rain (# mm even in the best # h window))": "§ # µ: lange Grundlagenfahrt drinnen empfohlen (Regen (# mm selbst im besten #-h-Fenster))",
  "¶: rain (# mm even in the best # h window) forecast": "¶: Regen vorhergesagt (# mm selbst im besten #-h-Fenster)",
  "¶: rain (# mm even in the best # h window) forecast for the endurance": "¶: Regen für die Grundlage vorhergesagt (# mm selbst im besten #-h-Fenster)",
  "¶: rain (# mm even in the best # h window) forecast for the long endurance ride": "¶: Regen für die lange Grundlagenfahrt vorhergesagt (# mm selbst im besten #-h-Fenster)",
  "Long endurance ride moved here from ¶: rain (# mm even in the best # h window) forecast there, a dry window here (#:#–#:#)": "Lange Grundlagenfahrt von ¶ hierher verschoben: Dort ist Regen vorhergesagt (# mm selbst im besten #-h-Fenster), hier gibt es ein trockenes Fenster (#:#–#:#)",
  "Long endurance ride moved to § # µ: rain (# mm even in the best # h window) forecast on § # µ": "Lange Grundlagenfahrt auf § # µ verschoben: Am § # µ ist Regen vorhergesagt (# mm selbst im besten #-h-Fenster)",
  "Ride it as an easy training ride (Z#, no racing): your ‡ race comes first": "Fahr es als lockere Trainingsfahrt (Z#, kein Rennen): Dein ‡-Rennen geht vor",
});
// B82: indoor / outdoor per weekday
Object.assign(_DE_RAW, {
  "Indoors: ERG mode holds the targets exactly; recoveries can be a little shorter if you feel good": "Drinnen: Der ERG-Modus hält die Zielwerte exakt; die Pausen dürfen etwas kürzer sein, wenn du dich gut fühlst",
  "Outdoors: pick a flat or gently rolling stretch and time the efforts by the clock; power spikes are normal, recover by feel": "Draußen: Such dir ein flaches oder leicht welliges Stück und stoppe die Belastungen mit der Uhr; Leistungsspitzen sind normal, erhole dich nach Gefühl",
  "Outdoors: a steady climb or a flat road; stay inside the range rather than chasing the exact number": "Draußen: ein gleichmäßiger Anstieg oder eine flache Straße; bleib im Bereich, statt der genauen Zahl hinterherzujagen",
  "Indoors: fan on, bottles within reach, change position now and then": "Drinnen: Ventilator an, Flaschen in Reichweite, ab und zu die Position wechseln",
  "Outdoors": "Draußen",
  "Capped at # h # indoors (planned # h #): longer than that is hard on a trainer": "Drinnen auf # h # begrenzt (geplant # h #): Länger ist auf dem Trainer sehr zäh",
  "Ride the rest outdoors on another day if you can": "Fahr den Rest, wenn möglich, an einem anderen Tag draußen",
  "# min warm-up, # efforts of # min at #–# W, each on a steady climb or flat road, with # min easy riding between, # min cool-down": "# min Einfahren, # Belastungen à # min bei #–# W, jeweils an einem gleichmäßigen Anstieg oder auf flacher Straße, dazwischen # min locker rollen, # min Ausfahren",
  "# min warm-up, # efforts of # min at #–# bpm (RPE #, comfortably hard), each on a steady climb or flat road, with # min easy riding between, # min cool-down": "# min Einfahren, # Belastungen à # min bei #–# bpm (RPE #, angenehm hart), jeweils an einem gleichmäßigen Anstieg oder auf flacher Straße, dazwischen # min locker rollen, # min Ausfahren",
  "# min warm-up, # efforts of # min at #–# bpm (RPE #), each on a steady climb or flat road, with # min easy riding between, # min cool-down": "# min Einfahren, # Belastungen à # min bei #–# bpm (RPE #), jeweils an einem gleichmäßigen Anstieg oder auf flacher Straße, dazwischen # min locker rollen, # min Ausfahren",
  "# min warm-up, # efforts of # min hard (RPE #–#, the hardest effort you can repeat for every rep), each on a steady climb or flat road, with # min easy riding between, # min cool-down": "# min Einfahren, # Belastungen à # min hart (RPE #–#, die härteste Belastung, die du bei jeder Wiederholung halten kannst), jeweils an einem gleichmäßigen Anstieg oder auf flacher Straße, dazwischen # min locker rollen, # min Ausfahren",
  "Indoor: set in your settings": "Drinnen: in deinen Einstellungen festgelegt",
  "Outdoor: set in your settings": "Draußen: in deinen Einstellungen festgelegt",
  "Indoor: # of your last # rides on this weekday were indoors": "Drinnen: # deiner letzten # Fahrten an diesem Wochentag waren drinnen",
  "Outdoor: # of your last # rides on this weekday were indoors": "Draußen: # deiner letzten # Fahrten an diesem Wochentag waren drinnen",
  "Outdoor: not enough rides on this weekday to tell": "Draußen: zu wenige Fahrten an diesem Wochentag, um es zu erkennen",
});
// B85: running and both sports
Object.assign(_DE_RAW, {
  "TSS # (pace)": "TSS # (Pace)",
  "IF # · TSS # (pace)": "IF # · TSS # (Pace)",
  "¤ (‡ race, ¶): # lighter days with an opener before it, # easy day after": "¤ (‡-Rennen, ¶): # leichtere Tage mit einem Öffner davor, # lockerer Tag danach",
  "Go: tempo day": "Los: Tempotag",
  "Go: short tempo day": "Los: kurzer Tempotag",
  "Go: hill day": "Los: Bergtag",
  "Go: short hill day": "Los: kurzer Bergtag",
  "Easy jog: threshold moves to §": "Locker traben: Die Schwelle wandert auf §",
  "Easy jog: VO#max moves to §": "Locker traben: VO#max wandert auf §",
  "Easy jog: tempo moves to §": "Locker traben: Das Tempo wandert auf §",
  "Easy jog: hill moves to §": "Locker traben: Die Bergeinheit wandert auf §",
  "# h # · # km · # m · #:# /km": "# h # · # km · # m · #:# /km",
  "# min · # km · # m · #:# /km": "# min · # km · # m · #:# /km",
  "# h · # km · # m · #:# /km": "# h · # km · # m · #:# /km",
  "HR # (#%) · # spm": "HF # (#%) · # spm",
  "# h # run": "# h # gelaufen",
  "# h run": "# h gelaufen",
  "# min easy jog with # strides, # min continuous at #:#–#:# /km, # min easy jog": "# min lockeres Einlaufen mit # Steigerungen, # min am Stück in #:#–#:# /km, # min lockeres Auslaufen",
  "# min easy jog with # strides, # min continuous at #–# bpm (RPE #), # min easy jog": "# min lockeres Einlaufen mit # Steigerungen, # min am Stück bei #–# bpm (RPE #), # min lockeres Auslaufen",
  "# min easy jog with # strides, # sets of # × (# s fast, # s jog) (fast = #:#–#:# /km) with # min jog between sets, # min easy jog": "# min lockeres Einlaufen mit # Steigerungen, # Serien zu # × (# s schnell, # s traben) (schnell = #:#–#:# /km) mit # min Trabpause zwischen den Serien, # min lockeres Auslaufen",
  "# min easy jog with # strides, # sets of # × (# s fast, # s jog) with # min jog between sets, # min easy jog": "# min lockeres Einlaufen mit # Steigerungen, # Serien zu # × (# s schnell, # s traben) mit # min Trabpause zwischen den Serien, # min lockeres Auslaufen",
  "# min easy jog with # strides, # × # m at #+ bpm by the end of each rep (RPE #–#) with # min jog, # min easy jog": "# min lockeres Einlaufen mit # Steigerungen, # × # m, am Ende jeder Wiederholung über # bpm (RPE #–#), mit # min Trabpause, # min lockeres Auslaufen",
  "# min easy jog with # strides, # × # m at #:#–#:# /km with # min jog, # min easy jog": "# min lockeres Einlaufen mit # Steigerungen, # × # m in #:#–#:# /km mit # min Trabpause, # min lockeres Auslaufen",
  "# min easy jog with # strides, # × # min at #:#–#:# /km with # min jog, # min easy jog": "# min lockeres Einlaufen mit # Steigerungen, # × # min in #:#–#:# /km mit # min Trabpause, # min lockeres Auslaufen",
  "# min easy jog with # strides, # × # min at #–# bpm (RPE #) with # min jog, # min easy jog": "# min lockeres Einlaufen mit # Steigerungen, # × # min bei #–# bpm (RPE #) mit # min Trabpause, # min lockeres Auslaufen",
  "# min easy jog with # strides, # × # min hard uphill (RPE #) on a steady hill, jog back down (# min), # min easy jog": "# min lockeres Einlaufen mit # Steigerungen, # × # min hart bergauf (RPE #) an einem gleichmäßigen Anstieg, locker zurücktraben (# min), # min lockeres Auslaufen",
  "# min run": "# min gelaufen",
  "#:# /km": "#:# /km",
  "#:#–#:# /km": "#:#–#:# /km",
  "#–# min easy, then # × # s strides (quick and relaxed, not a sprint) with # s walk or jog between": "#–# min locker, dann # × # s Steigerungen (schnell und locker, kein Sprint) mit # s Gehen oder Traben dazwischen",
  "#–# min very easy with # × # s strides at race pace, # s jog between": "#–# min sehr locker mit # × # s Steigerungen im Renntempo, # s Traben dazwischen",
  "**Peak week**: race-like quality for ¤ (long runs, tempo and hills) at a steady load (about +# fitness point)": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (lange Läufe, Tempo und Berg) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "**Peak week**: race-like quality for ¤ (long runs, tempo and hills) at a steady load (about +# fitness point); no extra recovery week after # build weeks, because the taper starting § # µ does that job": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (lange Läufe, Tempo und Berg) bei gleichbleibender Last (etwa +# Fitnesspunkt); keine zusätzliche Erholungswoche nach # Aufbauwochen, weil das Tapering ab § # µ diese Aufgabe übernimmt",
  "**Peak week**: race-like quality for ¤ (tempo, threshold and the long run) at a steady load (about +# fitness point)": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (Tempo, Schwelle und der lange Lauf) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "**Peak week**: race-like quality for ¤ (tempo, threshold and the long run) at a steady load (about +# fitness point); no extra recovery week after # build weeks, because the taper starting § # µ does that job": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (Tempo, Schwelle und der lange Lauf) bei gleichbleibender Last (etwa +# Fitnesspunkt); keine zusätzliche Erholungswoche nach # Aufbauwochen, weil das Tapering ab § # µ diese Aufgabe übernimmt",
  "**Peak week**: race-like quality for ¤ (threshold and VO#max, and bricks) at a steady load (about +# fitness point)": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (Schwelle und VO#max sowie Koppeltraining) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "**Peak week**: race-like quality for ¤ (threshold and VO#max, and bricks) at a steady load (about +# fitness point); no extra recovery week after # build weeks, because the taper starting § # µ does that job": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (Schwelle und VO#max sowie Koppeltraining) bei gleichbleibender Last (etwa +# Fitnesspunkt); keine zusätzliche Erholungswoche nach # Aufbauwochen, weil das Tapering ab § # µ diese Aufgabe übernimmt",
  "**Peak week**: race-like quality for ¤ (threshold on the bike and the run, long sessions and bricks) at a steady load (about +# fitness point)": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (Schwelle auf dem Rad und beim Laufen, lange Einheiten und Koppeltraining) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "**Peak week**: race-like quality for ¤ (threshold on the bike and the run, long sessions and bricks) at a steady load (about +# fitness point); no extra recovery week after # build weeks, because the taper starting § # µ does that job": "**Spitzenwoche**: wettkampfnahe Qualität für ¤ (Schwelle auf dem Rad und beim Laufen, lange Einheiten und Koppeltraining) bei gleichbleibender Last (etwa +# Fitnesspunkt); keine zusätzliche Erholungswoche nach # Aufbauwochen, weil das Tapering ab § # µ diese Aufgabe übernimmt",
  "30/30 run intervals": "30/30-Laufintervalle",
  "#/# run intervals (short)": "#/#-Laufintervalle (kurz)",
  "#/# run intervals": "#/#-Laufintervalle",
  "easy as planned (average heart rate # bpm).": "locker wie geplant (Herzfrequenz im Schnitt # bpm).",
  "but the average heart rate was # bpm while easy runs stay below # bpm.": "aber die Herzfrequenz lag im Schnitt bei # bpm, lockere Läufe bleiben unter # bpm.",
  "Average HR #": "Herzfrequenz im Schnitt #",
  "easy runs stay under #": "lockere Läufe bleiben unter #",
  "hard work.": "harte Arbeit.",
  "Planned a long run (# min": "Geplant war ein langer Lauf (# min",
  "Planned a recovery run (# min": "Geplant war ein Regenerationslauf (# min",
  "Planned a brick run (# min": "Geplant war ein Koppellauf (# min",
  "# of # min, but the run was too easy for the work blocks (average pace #:# /km, about #:# /km needed)": "# von # min, aber der Lauf war zu locker für die Belastungsblöcke (Durchschnittstempo #:# /km, nötig wären etwa #:# /km)",
  "# min (planned #), but the run was too easy for the work blocks (average pace #:# /km, about #:# /km needed)": "# min (geplant #), aber der Lauf war zu locker für die Belastungsblöcke (Durchschnittstempo #:# /km, nötig wären etwa #:# /km)",
  "# of # min, but the run was too easy for the work blocks (average heart rate # bpm)": "# von # min, aber der Lauf war zu locker für die Belastungsblöcke (Herzfrequenz im Schnitt # bpm)",
  "# min (planned #), but the run was too easy for the work blocks (average heart rate # bpm)": "# min (geplant #), aber der Lauf war zu locker für die Belastungsblöcke (Herzfrequenz im Schnitt # bpm)",
  "# of # min, average heart rate # bpm: hard work": "# von # min, Herzfrequenz im Schnitt # bpm: harte Arbeit",
  "# min (planned #), average heart rate # bpm: hard work": "# min (geplant #), Herzfrequenz im Schnitt # bpm: harte Arbeit",
  "No pace or heart rate to check the work blocks": "Kein Tempo und keine Herzfrequenz, um die Belastungsblöcke zu prüfen",
  "# of # min · too easy for the work blocks": "# von # min · zu locker für die Belastungsblöcke",
  "# min (planned #) · too easy for the work blocks": "# min (geplant #) · zu locker für die Belastungsblöcke",
  "# of # min · average pace #:# /km": "# von # min · Durchschnittstempo #:# /km",
  "# min (planned #) · average pace #:# /km": "# min (geplant #) · Durchschnittstempo #:# /km",
  "# of # min · average heart rate # bpm": "# von # min · Herzfrequenz im Schnitt # bpm",
  "# min (planned #) · average heart rate # bpm": "# min (geplant #) · Herzfrequenz im Schnitt # bpm",
  "# of # min · no pace to check": "# von # min · kein Tempo zum Prüfen",
  "# min (planned #) · no pace to check": "# min (geplant #) · kein Tempo zum Prüfen",
  "# of # min planned (average pace #:# /km)": "# von # min geplant (Durchschnittstempo #:# /km)",
  "# of # min planned (average heart rate # bpm)": "# von # min geplant (Herzfrequenz im Schnitt # bpm)",
  "The run on § # µ was too easy for the key session": "Der Lauf am § # µ war zu locker für die Schlüsseleinheit",
  "# min (planned #)": "# min (geplant #)",
  "easy as planned (average pace #:# /km).": "locker wie geplant (Durchschnittstempo #:# /km).",
  "Planned an easy run (# min": "Geplant war ein lockerer Lauf (# min",
  "easy)": "locker)",
  "but the average pace was #:# /km while easy runs stay slower than #:# /km.": "aber das Durchschnittstempo lag bei #:# /km, lockere Läufe bleiben langsamer als #:# /km.",
  "Average pace #:# /km": "Durchschnittstempo #:# /km",
  "easy runs stay slower than #:# /km": "lockere Läufe bleiben langsamer als #:# /km",
  "average pace #:# /km (about #:# /km needed for the work blocks).": "Durchschnittstempo #:# /km (für die Belastungsblöcke wären etwa #:# /km nötig).",
  "average pace #:# /km": "Durchschnittstempo #:# /km",
  "No key run on § # µ.": "Kein Schlüssellauf am § # µ.",
  "No key run on § # µ or the day after.": "Kein Schlüssellauf am § # µ oder am Tag danach.",
  "No run on § # µ or the day after": "Kein Lauf am § # µ oder am Tag danach",
  "30/30 run intervals (short)": "30/30-Laufintervalle (kurz)",
  "A #–# % hill: drive the arms, quick steps, tall posture": "Ein Anstieg mit #–# %: kräftiger Armeinsatz, schnelle Schritte, aufrechte Haltung",
  "At most # run days a week at your current running fitness: # easy runs become rest days (cycling or swimming instead is fine)": "Höchstens # Lauftage pro Woche bei deiner aktuellen Lauffitness: # lockere Läufe werden zu Ruhetagen (Radfahren oder Schwimmen stattdessen ist in Ordnung)",
  "At most # run days a week at your current running fitness: one easy run becomes a rest day (cycling or swimming instead is fine)": "Höchstens # Lauftage pro Woche bei deiner aktuellen Lauffitness: Ein lockerer Lauf wird zum Ruhetag (Radfahren oder Schwimmen stattdessen ist in Ordnung)",
  "Bike and run": "Rad und Lauf",
  "Bike and run: one load budget for both sports, one key session each, and never two hard days in a row, whatever the sport": "Rad und Lauf: ein Lastbudget für beide Sportarten, je eine Schlüsseleinheit und nie zwei harte Tage hintereinander, egal in welcher Sportart",
  "Bike and run: power for rides, pace for runs, one load budget for both": "Rad und Lauf: Leistung fürs Rad, Pace fürs Laufen, ein Lastbudget für beides",
  "Bottles filled, number on, a last toilet stop": "Flaschen gefüllt, Startnummer dran, ein letzter Toilettengang",
  "Breakfast #–# h before: normal, carb-rich": "Frühstück #–# h vorher: normal, kohlenhydratreich",
  "Brick": "Koppellauf",
  "Brick for ¤: the long ride ends with a # min easy run": "Koppeltraining für ¤: Die lange Fahrt endet mit # min lockerem Laufen",
  "Brick: straight off the bike, # min easy run (#:#–#:# /km) to get used to running on tired legs": "Koppellauf: direkt vom Rad # min locker laufen (#:#–#:# /km), um das Laufen mit müden Beinen zu gewöhnen",
  "Brick: straight off the bike, # min easy run (below # bpm) to get used to running on tired legs": "Koppellauf: direkt vom Rad # min locker laufen (unter # bpm), um das Laufen mit müden Beinen zu gewöhnen",
  "Comfortably hard: you could hold it for about an hour": "Angenehm hart: Du könntest es etwa eine Stunde halten",
  "Cruise intervals": "Schwellenintervalle (Lauf)",
  "Cruise intervals (short)": "Schwellenintervalle (Lauf, kurz)",
  "Cycling": "Radfahren",
  "Easy": "Locker",
  "Easy jog or rest today": "Heute locker traben oder Ruhetag",
  "Easy run": "Lockerer Lauf",
  "Easy run + strides": "Lockerer Lauf + Steigerungen",
  "Easy run with strides today": "Heute lockerer Lauf mit Steigerungen",
  "Easy run: conversational pace": "Lockerer Lauf: Plaudertempo",
  "Easy, conversational pace (RPE #–#)": "Lockeres Tempo, bei dem du dich unterhalten kannst (RPE #–#)",
  "Even pace, relaxed shoulders": "Gleichmäßiges Tempo, lockere Schultern",
  "Fast finish: the last # min at #:#–#:# /km": "Schneller Schluss: die letzten # min in #:#–#:# /km",
  "Fast finish: the last # min at #–# bpm": "Schneller Schluss: die letzten # min bei #–# bpm",
  "Focus for ¤: long runs, tempo and hills": "Fokus für ¤: lange Läufe, Tempo und Berg",
  "Focus for ¤: tempo, threshold and the long run": "Fokus für ¤: Tempo, Schwelle und der lange Lauf",
  "Focus for ¤: threshold and VO#max, and bricks": "Fokus für ¤: Schwelle und VO#max sowie Koppeltraining",
  "Focus for ¤: threshold on the bike and the run, long sessions and bricks": "Fokus für ¤: Schwelle auf dem Rad und beim Laufen, lange Einheiten und Koppeltraining",
  "Fuel prep: mix # bottle, pack spares": "Verpflegung vorbereiten: # Flasche mischen, Reserve einpacken",
  "Fuel prep: mix # bottles, pack spares": "Verpflegung vorbereiten: # Flaschen mischen, Reserve einpacken",
  "Good form, quick feet": "Saubere Technik, schnelle Füße",
  "Hard days never back to back": "Harte Tage nie direkt hintereinander",
  "Hill repeats": "Bergsprints",
  "Hill repeats (short)": "Bergsprints (kurz)",
  "Hills": "Berg",
  "Hills level #": "Berg, Stufe #",
  "Keep heart rate below # bpm; slow down on hills instead of pushing": "Halte die Herzfrequenz unter # bpm; an Anstiegen langsamer werden, statt zu drücken",
  "Last rep as fast as the first; on a track or a flat loop": "Die letzte Wiederholung so schnell wie die erste; auf der Bahn oder einer flachen Runde",
  "Legs should feel light, not tired": "Die Beine sollen sich leicht anfühlen, nicht müde",
  "Long endurance ride + brick run": "Lange Grundlagenfahrt + Koppellauf",
  "Long ride moved here to make room for the VO#max repeats on § # µ": "Lange Fahrt hierher verschoben, um Platz für die VO#max-Wiederholungen am § # µ zu schaffen",
  "Long ride moved here to make room for the cruise intervals on § # µ": "Lange Fahrt hierher verschoben, um Platz für die Schwellenintervalle am § # µ zu schaffen",
  "Long ride moved here to make room for the tempo run on § # µ": "Lange Fahrt hierher verschoben, um Platz für den Tempolauf am § # µ zu schaffen",
  "Long ride moved to § # µ to make room for the VO#max repeats": "Lange Fahrt auf § # µ verschoben, um Platz für die VO#max-Wiederholungen zu schaffen",
  "Long ride moved to § # µ to make room for the cruise intervals": "Lange Fahrt auf § # µ verschoben, um Platz für die Schwellenintervalle zu schaffen",
  "Long ride moved to § # µ to make room for the tempo run": "Lange Fahrt auf § # µ verschoben, um Platz für den Tempolauf zu schaffen",
  "Long run": "Langer Lauf",
  "Long run cut to # h #: at most # % of the week's running": "Langer Lauf auf # h # gekürzt: höchstens # % des Wochenumfangs beim Laufen",
  "Long run cut to # h: at most # % of the week's running": "Langer Lauf auf # h gekürzt: höchstens # % des Wochenumfangs beim Laufen",
  "Long run cut to # min: at most # % of the week's running": "Langer Lauf auf # min gekürzt: höchstens # % des Wochenumfangs beim Laufen",
  "Long run level #": "Langer Lauf, Stufe #",
  "Long run moved here to make room for the VO#max repeats on § # µ": "Langer Lauf hierher verschoben, um Platz für die VO#max-Wiederholungen am § # µ zu schaffen",
  "Long run moved here to make room for the cruise intervals on § # µ": "Langer Lauf hierher verschoben, um Platz für die Schwellenintervalle am § # µ zu schaffen",
  "Long run moved here to make room for the hill repeats on § # µ": "Langer Lauf hierher verschoben, um Platz für die Bergsprints am § # µ zu schaffen",
  "Long run moved here to make room for the tempo run on § # µ": "Langer Lauf hierher verschoben, um Platz für den Tempolauf am § # µ zu schaffen",
  "Long run moved to § # µ to make room for the VO#max repeats": "Langer Lauf auf § # µ verschoben, um Platz für die VO#max-Wiederholungen zu schaffen",
  "Long run moved to § # µ to make room for the cruise intervals": "Langer Lauf auf § # µ verschoben, um Platz für die Schwellenintervalle zu schaffen",
  "Long run moved to § # µ to make room for the hill repeats": "Langer Lauf auf § # µ verschoben, um Platz für die Bergsprints zu schaffen",
  "Long run moved to § # µ to make room for the tempo run": "Langer Lauf auf § # µ verschoben, um Platz für den Tempolauf zu schaffen",
  "Long run, fast finish": "Langer Lauf mit schnellem Schluss",
  "Long run: keep it easy": "Langer Lauf: locker bleiben",
  "New to running (run fitness under #): one key run a week until bones and tendons are used to the impact": "Neu beim Laufen (Lauffitness unter #): ein Schlüssellauf pro Woche, bis sich Knochen und Sehnen an die Stoßbelastung gewöhnt haben",
  "No room left for the 30/30 run intervals without stacking hard days": "Kein Platz mehr für die 30/30-Laufintervalle, ohne harte Tage zu stapeln",
  "No room left for the Cruise intervals without stacking hard days": "Kein Platz mehr für die Schwellenintervalle (Lauf), ohne harte Tage zu stapeln",
  "No room left for the Hill repeats without stacking hard days": "Kein Platz mehr für die Bergsprints, ohne harte Tage zu stapeln",
  "No room left for the Tempo run without stacking hard days": "Kein Platz mehr für den Tempolauf, ohne harte Tage zu stapeln",
  "No room left for the VO#max repeats without stacking hard days": "Kein Platz mehr für die VO#max-Wiederholungen, ohne harte Tage zu stapeln",
  "Optional: skip it if your legs are sore": "Optional: Lass ihn aus, wenn deine Beine schmerzen",
  "Pace #:#–#:# /km": "Pace #:#–#:# /km",
  "Peak week: race-like quality for ¤ (long runs, tempo and hills) at a steady load (about +# fitness point)": "Spitzenwoche: wettkampfnahe Qualität für ¤ (lange Läufe, Tempo und Berg) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "Peak week: race-like quality for ¤ (long runs, tempo and hills) at a steady load (about +# fitness point); no extra recovery week after # build weeks, because the taper starting § # µ does that job": "Spitzenwoche: wettkampfnahe Qualität für ¤ (lange Läufe, Tempo und Berg) bei gleichbleibender Last (etwa +# Fitnesspunkt); keine zusätzliche Erholungswoche nach # Aufbauwochen, weil das Tapering ab § # µ diese Aufgabe übernimmt",
  "Peak week: race-like quality for ¤ (tempo, threshold and the long run) at a steady load (about +# fitness point)": "Spitzenwoche: wettkampfnahe Qualität für ¤ (Tempo, Schwelle und der lange Lauf) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "Peak week: race-like quality for ¤ (tempo, threshold and the long run) at a steady load (about +# fitness point); no extra recovery week after # build weeks, because the taper starting § # µ does that job": "Spitzenwoche: wettkampfnahe Qualität für ¤ (Tempo, Schwelle und der lange Lauf) bei gleichbleibender Last (etwa +# Fitnesspunkt); keine zusätzliche Erholungswoche nach # Aufbauwochen, weil das Tapering ab § # µ diese Aufgabe übernimmt",
  "Peak week: race-like quality for ¤ (threshold and VO#max, and bricks) at a steady load (about +# fitness point)": "Spitzenwoche: wettkampfnahe Qualität für ¤ (Schwelle und VO#max sowie Koppeltraining) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "Peak week: race-like quality for ¤ (threshold and VO#max, and bricks) at a steady load (about +# fitness point); no extra recovery week after # build weeks, because the taper starting § # µ does that job": "Spitzenwoche: wettkampfnahe Qualität für ¤ (Schwelle und VO#max sowie Koppeltraining) bei gleichbleibender Last (etwa +# Fitnesspunkt); keine zusätzliche Erholungswoche nach # Aufbauwochen, weil das Tapering ab § # µ diese Aufgabe übernimmt",
  "Peak week: race-like quality for ¤ (threshold on the bike and the run, long sessions and bricks) at a steady load (about +# fitness point)": "Spitzenwoche: wettkampfnahe Qualität für ¤ (Schwelle auf dem Rad und beim Laufen, lange Einheiten und Koppeltraining) bei gleichbleibender Last (etwa +# Fitnesspunkt)",
  "Peak week: race-like quality for ¤ (threshold on the bike and the run, long sessions and bricks) at a steady load (about +# fitness point); no extra recovery week after # build weeks, because the taper starting § # µ does that job": "Spitzenwoche: wettkampfnahe Qualität für ¤ (Schwelle auf dem Rad und beim Laufen, lange Einheiten und Koppeltraining) bei gleichbleibender Last (etwa +# Fitnesspunkt); keine zusätzliche Erholungswoche nach # Aufbauwochen, weil das Tapering ab § # µ diese Aufgabe übernimmt",
  "Pre-race shakeout": "Vorbelastungslauf",
  "Progression long run": "Langer Steigerungslauf",
  "Progression: build over the last # min up to #:#–#:# /km": "Steigerung: über die letzten # min bis auf #:#–#:# /km",
  "Progression: build over the last # min up to #–# bpm": "Steigerung: über die letzten # min bis auf #–# bpm",
  "Recovery run": "Erholungslauf",
  "Run volume held at about # h # this week: at most # % more than your recent weeks, so bones and tendons keep up": "Laufumfang diese Woche bei etwa # h # gehalten: höchstens # % mehr als in den letzten Wochen, damit Knochen und Sehnen mithalten",
  "Run volume held at about # h this week: at most # % more than your recent weeks, so bones and tendons keep up": "Laufumfang diese Woche bei etwa # h gehalten: höchstens # % mehr als in den letzten Wochen, damit Knochen und Sehnen mithalten",
  "Run volume held at about # min this week: at most # % more than your recent weeks, so bones and tendons keep up": "Laufumfang diese Woche bei etwa # min gehalten: höchstens # % mehr als in den letzten Wochen, damit Knochen und Sehnen mithalten",
  "Running": "Laufen",
  "Running focus: pace and heart-rate zones; the power tab is for rides only": "Lauffokus: Pace- und Herzfrequenzzonen; der Leistungs-Tab gilt nur für Radfahrten",
  "Running focus: run-only week, two key runs and a long run, easy runs in between": "Lauffokus: reine Laufwoche, zwei Schlüsselläufe und ein langer Lauf, dazwischen lockere Läufe",
  "Speed": "Schnelligkeit",
  "Steady and controlled (RPE #), a pace you could race for about two hours": "Gleichmäßig und kontrolliert (RPE #), ein Tempo, das du etwa zwei Stunden im Wettkampf laufen könntest",
  "Steady and easy (RPE #–#), heart rate below # bpm": "Gleichmäßig und locker (RPE #–#), Herzfrequenz unter # bpm",
  "Strength for running with less impact than speed work": "Kraft fürs Laufen mit weniger Stoßbelastung als Tempotraining",
  "Take water; beyond # min, #–# g carbs per hour": "Nimm Wasser mit; ab # min #–# g Kohlenhydrate pro Stunde",
  "Tempo level #": "Tempo, Stufe #",
  "Tempo run": "Tempolauf",
  "Tempo run (short)": "Tempolauf (kurz)",
  "That is a lot of grey-zone running": "Das ist viel Laufen in der Grauzone",
  "VO#max repeats": "VO#max-Wiederholungen",
  "VO#max repeats (short)": "VO#max-Wiederholungen (kurz)",
  "Very easy jog (RPE #–#), walk breaks are fine": "Sehr lockeres Traben (RPE #–#), Gehpausen sind in Ordnung",
  "Volume about #% lower while the intensity stays (short versions of the key sessions), no long run": "Umfang etwa #% niedriger, die Intensität bleibt (kurze Versionen der Schlüsseleinheiten), kein langer Lauf",
  "bike threshold HR + #": "Schwellen-HF Rad + #",
  "by feel (RPE #)": "nach Gefühl (RPE #)",
  "duathlon": "Duathlon",
  "estimated from heart rate": "aus der Herzfrequenz geschätzt",
  "from your best efforts": "aus deinen Bestleistungen",
  "from your hardest runs": "aus deinen härtesten Läufen",
  "trail run": "Traillauf",
  "triathlon": "Triathlon",
  "‡ duathlon · ≈ # h # · # km": "Duathlon (‡) · ≈ # h # · # km",
  "‡ race, duathlon, § # µ, about # h # (estimated)": "‡-Rennen, Duathlon, § # µ, etwa # h # (geschätzt)",
  "‡ race, run, § # µ, about # h # (estimated)": "‡-Rennen, Lauf, § # µ, etwa # h # (geschätzt)",
  "‡ race, run, § # µ, about # min (estimated)": "‡-Rennen, Lauf, § # µ, etwa # min (geschätzt)",
  "‡ race, trail run, § # µ, about # h #": "‡-Rennen, Traillauf, § # µ, etwa # h #",
  "‡ race, trail run, § # µ, about # h # (estimated)": "‡-Rennen, Traillauf, § # µ, etwa # h # (geschätzt)",
  "‡ race, trail run, § # µ, about # min (estimated)": "‡-Rennen, Traillauf, § # µ, etwa # min (geschätzt)",
  "‡ race, triathlon, § # µ, about # h # (estimated)": "‡-Rennen, Triathlon, § # µ, etwa # h # (geschätzt)",
  "‡ race, triathlon, § # µ, about # h (estimated)": "‡-Rennen, Triathlon, § # µ, etwa # h (geschätzt)",
  "‡ run · ≈ # h # · # km": "Lauf (‡) · ≈ # h # · # km",
  "‡ run · ≈ # min · # km": "Lauf (‡) · ≈ # min · # km",
  "‡ trail run · ≈ # h # · # km": "Traillauf (‡) · ≈ # h # · # km",
  "‡ trail run · ≈ # min · # km": "Traillauf (‡) · ≈ # min · # km",
  "‡ triathlon · ≈ # h # · # km": "Triathlon (‡) · ≈ # h # · # km",
  "‡ triathlon · ≈ # h · # km": "Triathlon (‡) · ≈ # h · # km",
  "≤ #:# /km": "≤ #:# /km",
  "≥ #:# /km": "≥ #:# /km",
});
// morning brief (B14 v2): the templates of _brief, built from small lists so every combination has German
(() => {
  const K = { 'VO2max': 'VO2max', 'threshold': 'Schwelle', 'sweet spot': 'Sweet Spot', 'anaerobic': 'anaerob', 'gravel': 'Gravel', 'tempo': 'Tempo', 'hill': 'Berg' };
  const KT = { 'VO2max': 'VO2max', 'threshold': 'Schwelle', 'sweet spot': 'Sweet Spot', 'anaerobic': 'Anaerob', 'gravel': 'Gravel', 'tempo': 'Tempo', 'hill': 'Berg' };
  const O = { 'endurance ride': 'Grundlagenfahrt', 'long ride': 'lange Fahrt', 'the planned ride': 'die geplante Fahrt',
              'easy run': 'lockeren Lauf', 'long run': 'langen Lauf', 'the planned run': 'den geplanten Lauf' };
  const T = { 'at': 'bei', 'under': 'unter', 'over': 'über' }, U = ['# W', '#–# W', '# bpm', '#–# bpm', '#:# /km', '#:#–#:# /km'];
  const R = { '#×# min': '#×# min', '#×# s': '#×# s' };
  for (let n = 2; n <= 12; n++) { const x = `${Array(n).fill('#').join('-')} min`; R[x] = x; }   // session formats: pyramid and descending blocks
  const D = ['# min', '# h', '# h #'];
  const o = {
    'No health data since § # µ': 'Keine Gesundheitsdaten seit § # µ', 'No health data yet': 'Noch keine Gesundheitsdaten',
    'No sleep data from last night yet': 'Noch keine Schlafdaten von letzter Nacht',
    'Readiness good': 'Bereitschaft gut', 'Readiness reduced': 'Bereitschaft reduziert', 'Readiness low': 'Bereitschaft niedrig',
    'Readiness unclear': 'Bereitschaft unklar', 'Readiness: not enough history yet': 'Bereitschaft: noch zu wenig Verlauf',
    'HRV normal': 'HRV normal', 'signals normal': 'Werte normal', 'signals down': 'Werte schwächer', 'HRV low': 'HRV niedrig',
    'resting HR up': 'Ruhepuls erhöht', 'short sleep': 'kurzer Schlaf', 'breathing rate up': 'Atemfrequenz erhöht',
    'wrist temperature up': 'Handgelenktemperatur erhöht', 'restless sleep': 'unruhiger Schlaf',
    'debt # h': 'Schuld # h', 'by feel': 'nach Gefühl', 'Adjusted': 'Angepasst', 'Today': 'Heute',
    'Ready #': 'Bereit #', 'Ease off #': 'Nimm raus #', 'Recover #': 'Erholen #',
    'you feel off': 'du fühlst dich nicht fit', 'you reported being sick': 'du hast dich krank gemeldet', 'no time today': 'heute keine Zeit',
    'rest today': 'heute Ruhe', 'easy spin at most': 'höchstens locker ausrollen', 'easing back in': 'langsamer Wiedereinstieg', 'rest day': 'Ruhetag',
    'main set cut by a third': 'Hauptteil um ein Drittel gekürzt', 'moved to §': 'verschoben auf §',
    'cut to # min to fit your time': 'auf # min gekürzt, passend zu deiner Zeit', 'short version to fit your # min': 'kurze Version für deine # min',
    'only # min': 'nur # min', 'only # min today': 'heute nur # min',
  };
  for (const d of D) for (const e of D) o[`Sleep ${d} of ${e}`] = `Schlaf ${d} von ${e}`;
  for (const [k, v] of Object.entries(KT)) { const t = k.charAt(0).toUpperCase() + k.slice(1); o[t] = v; for (const r of Object.keys(R)) o[`${t} ${r}`] = `${v} ${R[r]}`; }
  for (const [k, v] of Object.entries({ ...K, ...O })) { o[`easy spin instead of ${k}`] = `locker ausrollen statt ${v}`; o[`easy jog instead of ${k}`] = `locker joggen statt ${v}`; }
  for (const [t, tv] of Object.entries(T)) for (const u of U) { o[`${t} ${u}`] = `${tv} ${u}`; for (const r of Object.keys(R)) o[`${r} ${t} ${u}`] = `${R[r]} ${tv} ${u}`; }
  for (const r of Object.keys(R)) { o[r] = R[r]; o[`${r} by feel`] = `${R[r]} nach Gefühl`; }
  const v2 = t => t.replace(/VO2max/g, 'VO#max');         // the tokeniser turns the 2 of VO2max into a number mark
  for (const k of Object.keys(o)) if (_DE_RAW[v2(k)] === undefined) _DE_RAW[v2(k)] = v2(o[k]);
})();
// B86: German for the sentences the QA sweep found still English (readiness reactions, hours cut, blocked days, trends, run notes)
(() => {
  const o = {};
  const both = (k, v) => { o[k] = v; const l = k.charAt(0).toLowerCase() + k.slice(1); if (l !== k) o[l] = v.charAt(0).toLowerCase() + v.slice(1); const C = k.charAt(0).toUpperCase() + k.slice(1); if (C !== k) o[C] = v.charAt(0).toUpperCase() + v.slice(1); };
  // hours cut: head and the run pieces ("# h #" is 4 h 30)
  for (const d of ['# h #']) { o[`Fitted to your ${d}`] = `An deine ${d} angepasst`; o[`Fitted to your ${d} this week`] = `An deine ${d} diese Woche angepasst`; o[`Week fitted to your ${d}`] = `Woche an deine ${d} angepasst`; }
  o['shorter endurance runs'] = 'kürzere Grundlagenläufe'; o['no run on ¦'] = 'kein Lauf am ¦'; o['no run on §'] = 'kein Lauf am §'; o['a shorter long run'] = 'ein kürzerer langer Lauf';
  // blocked days
  const BR = { holiday: 'Urlaub', travelling: 'Reise', unwell: 'krank', blocked: 'gesperrt' };
  o['# day blocked'] = '# Tag gesperrt'; o['# days blocked'] = '# Tage gesperrt';
  for (const [k, v] of Object.entries(BR)) { o[`# day blocked this week (${k})`] = `# Tag diese Woche gesperrt (${v})`; o[`# days blocked this week (${k})`] = `# Tage diese Woche gesperrt (${v})`; }
  both('the target is scaled to the days left', 'das Ziel wird auf die verbleibenden Tage angepasst'); both('the target is scaled to the # days left', 'das Ziel wird auf die # verbleibenden Tage angepasst');
  both('nothing is made up later', 'nichts wird nachgeholt');
  // readiness
  o['Readiness is not available yet'] = 'Die Bereitschaft ist noch nicht verfügbar'; o['only # night of history'] = 'nur # Nacht Verlauf';
  o['Readiness is not available yet: only # day of HRV so far, about # are needed for your personal normal range'] = 'Die Bereitschaft ist noch nicht verfügbar: bisher nur # Tag HRV, etwa # werden für deinen persönlichen Normalbereich gebraucht';
  o['Moved'] = 'Verschoben'; o['Easy ride'] = 'Lockere Fahrt';
  both('Keep it light', 'Halte es leicht'); both('Easy suits today', 'Heute passt locker'); both('Easy spin or rest instead', 'Stattdessen locker ausrollen oder Pause');
  both('Keep it easy, and short if your legs feel heavy', 'Halte es locker, bei schweren Beinen auch kurz');
  both('good that today is easy', 'gut, dass heute locker ist');
  both('do the session, but cut the main set by a third and stop if power fades or heart rate runs unusually high', 'mach die Einheit, kürze aber den Hauptteil um ein Drittel und brich ab, wenn die Leistung nachlässt oder die Herzfrequenz ungewöhnlich hoch ist');
  both('do the session, but cut the main set by a third and stop if the effort feels much harder than usual or heart rate runs unusually high', 'mach die Einheit, kürze aber den Hauptteil um ein Drittel und brich ab, wenn sich die Belastung viel härter anfühlt als sonst oder die Herzfrequenz ungewöhnlich hoch ist');
  both('keep it strictly in Z# and cut it short if your legs feel heavy', 'bleib strikt in Z# und brich ab, wenn sich die Beine schwer anfühlen');
  both('keep it very easy (Z#) and cut it short if your legs feel heavy', 'fahr ganz locker (Z#) und brich ab, wenn sich die Beine schwer anfühlen');
  both('keep it easy and cut it short if your legs feel heavy', 'fahr locker und brich ab, wenn sich die Beine schwer anfühlen');
  both('start conservatively and decide after the first #–# minutes', 'starte vorsichtig und entscheide nach den ersten #–# Minuten');
  both('if you feel unwell, ride easy or stop', 'wenn du dich unwohl fühlst, fahr locker oder brich ab');
  // trends (B92): every combination of HRV / resting HR / sleep. A sleep amount is "# min" or "# h #" (rule 9 durations).
  const TM = [['hrv', 'HRV', 'HRV', 'Die HRV', ['#%'], '# ms', 'HRV-Trend', null, 'HRV'], ['rhr', 'Resting HR', 'resting HR', 'Der Ruhepuls', ['# bpm'], '# bpm', 'Ruhepulstrend', null, 'Ruhepuls'],
              ['sleep', 'Sleep', 'sleep', 'Der Schlaf', ['# min', '# h #'], '# h #', 'Schlaftrend', null, 'Schlaf'],
              ['weight', 'Weight', 'weight', 'Das Gewicht', ['# kg'], '# kg', 'Gewichtstrend', null, 'Gewicht'], ['vo2', 'VO2max', 'VO2max', 'Die VO#max', ['# ml/kg/min'], '# ml/kg/min', 'VO#max-Trend', null, 'VO#max']];
  const SLD = { up: 'länger', down: 'kürzer' }, HL = { up: ['higher', 'höher'], down: ['lower', 'niedriger'] };
  for (const [k, L, nmE, De, amts, now, trendDe] of TM) {
    for (const dir of ['up', 'down']) for (const amt of amts) {
      const [hl, hd] = HL[dir], dd = k === 'sleep' ? SLD[dir] : hd;
      const na = (amt.match(/#/g) || []).length, ix = (t, from) => t.replace(/#/g, () => `{#${from++}}`);   // numbers are filled in order of the English sentence
      o[`${L} is ${amt} ${hl} this week than in the last # weeks (${now})`] = `${De} ist diese Woche um ${amt} ${dd} als in den letzten # Wochen (${now})`;
      o[`${L} is ${amt} ${hl} over the last # weeks than in the # months before (${now})`] = `${De} ist in den letzten {#${na + 1}} Wochen um ${ix(amt, 1)} ${dd} als in den {#${na + 2}} Monaten davor (${ix(now, na + 3)})`;
      o[`${amt} ${hl} than the same weeks a year ago (${now})`] = `${amt} ${dd} als in denselben Wochen vor einem Jahr (${now})`;
    }
    const art = k === 'hrv' ? 'an' : 'a', nameE = k === 'hrv' || k === 'vo2' ? L : nmE;
    o[`Not enough data yet: ${art} ${nameE} trend needs ${k === 'weight' || k === 'vo2' ? 'a few weeks' : 'about # weeks'} of readings`] =
      `Noch zu wenig Daten: Für einen ${trendDe} braucht es ${k === 'weight' || k === 'vo2' ? 'ein paar Wochen' : 'etwa # Wochen'} Messungen`;
    o[`No recent ${nameE} readings (the last one is from § # µ)`] = `Keine aktuellen ${{ hrv: 'HRV-Messungen', rhr: 'Ruhepuls-Messungen', sleep: 'Schlafdaten', weight: 'Gewichtsmessungen', vo2: 'VO#max-Messungen' }[k]} (die ${k === 'sleep' ? 'letzten sind' : 'letzte ist'} vom § # µ)`;
    // steady / year sentences with a sleep duration ("# h #")
    if (k === 'sleep') {
      o['Sleep is steady at # h #'] = 'Der Schlaf ist stabil bei # h #';
      o['Sleep is steady at # h #, inside your usual range of # h #–# h #'] = 'Der Schlaf ist stabil bei # h #, innerhalb deines üblichen Bereichs von # h #–# h #';
      o['Sleep is steady at # h #, a little above your usual range of # h #–# h #, but not a clear change yet'] = 'Der Schlaf ist stabil bei # h #, etwas über deinem üblichen Bereich von # h #–# h #, aber noch keine klare Veränderung';
      o['Sleep is steady at # h #, a little below your usual range of # h #–# h #, but not a clear change yet'] = 'Der Schlaf ist stabil bei # h #, etwas unter deinem üblichen Bereich von # h #–# h #, aber noch keine klare Veränderung';
      o['About the same as a year ago (# h #)'] = 'Etwa so wie vor einem Jahr (# h #)';
    }
  }
  const MK = TM.slice(0, 3), SA = ['# min', '# h #'];
  const part = (m, i, crept, amt) => {
    const [k, L, nmE] = m, up = k === 'rhr', name = i === 0 || k === 'hrv' ? L : nmE;
    const a = amt || m[4][0];
    const en = `${name} ${crept ? (up ? 'has crept up' : 'has crept down') : (up ? 'is up' : 'is down')} ${a}`;
    const dePart = { hrv: [`die HRV ist um ${a} gesunken`, `die HRV um ${a} gesunken ist`], rhr: [`der Ruhepuls ist um ${a} gestiegen`, `der Ruhepuls um ${a} gestiegen ist`],
                     sleep: [`der Schlaf ist um ${a} kürzer geworden`, `der Schlaf um ${a} kürzer geworden ist`] }[k];
    return [en, dePart[0], dePart[1]];
  };
  const subsets = [[0, 1], [0, 2], [1, 2], [0, 1, 2]];
  for (const sub of subsets) for (let mask = 0; mask < (1 << sub.length); mask++) for (const sa of (sub.includes(2) ? SA : [null])) {
    const ps = sub.map((mi, i) => part(MK[mi], i, !!(mask >> i & 1), mi === 2 ? sa : null));
    const en = ps.length === 2 ? `${ps[0][0]} while ${ps[1][0]}` : `${ps.slice(0, -1).map(x => x[0]).join(', ')} and ${ps[2][0]}`;
    const de = ps.length === 2 ? `${ps[0][1]}, während ${ps[1][2]}` : `${ps[0][1]}, ${ps[1][1]} und ${ps[2][1]}`;
    const cap = de.charAt(0).toUpperCase() + de.slice(1);
    o[`${en}: often a sign of built-up fatigue, stress or getting sick`] = `${cap}: oft ein Zeichen für angesammelte Müdigkeit, Stress oder eine beginnende Krankheit`;
    o[`Trend warning: ${en}: often a sign of built-up fatigue, stress or getting sick`] = `Trendwarnung: ${cap}: oft ein Zeichen für angesammelte Müdigkeit, Stress oder eine beginnende Krankheit`;
  }
  for (const sg of ['−', '+']) for (const d of ['# min', '# h #']) o[`${sg}${d}`] = `${sg}${d}`;   // signed sleep change (card change text)
  o['The plan holds back harder weeks until this settles'] = 'Der Plan verzichtet auf härtere Wochen, bis sich das legt';
  for (const sub of subsets) {
    const ls = sub.map(i => TM[i]);
    const nm = ls.map((t, i) => i === 0 || t[0] === 'hrv' ? t[1] : t[2]);
    const list = nm.length === 2 ? nm.join(' and ') : `${nm[0]}, ${nm[1]} and ${nm[2]}`;
    const deL = ls.length === 2 ? `${ls[0][8]} und ${ls[1][8]}` : `${ls[0][8]}, ${ls[1][8]} und ${ls[2][8]}`;
    o[`${list} are ${ls.length === 2 ? 'both' : 'all'} moving the wrong way`] = `${deL} entwickeln sich ${ls.length === 2 ? 'beide' : 'alle'} in die falsche Richtung`;
    o[`${list} are moving the wrong way`] = `${deL} entwickeln sich in die falsche Richtung`;
  }
  for (const [, L, , De] of MK) o[`${L} is moving the wrong way; the others are steady`] = `${De} entwickelt sich in die falsche Richtung; die anderen sind stabil`;
  o['HRV, resting HR and sleep are steady'] = 'HRV, Ruhepuls und Schlaf sind stabil'; o['Nothing to change'] = 'Nichts zu ändern'; o['Nothing to change yet'] = 'Noch nichts zu ändern';
  o['A lower HRV over weeks often means built-up fatigue or stress: keep easy days easy'] = 'Eine über Wochen niedrigere HRV deutet oft auf angesammelte Müdigkeit oder Stress hin: Halte lockere Tage locker';
  o['A higher resting heart rate over weeks often means fatigue, stress or heat: keep easy days easy'] = 'Ein über Wochen höherer Ruhepuls deutet oft auf Müdigkeit, Stress oder Hitze hin: Halte lockere Tage locker';
  o['Less sleep makes hard sessions harder to recover from'] = 'Weniger Schlaf macht harte Einheiten schwerer zu verkraften'; o['Aim for # h # before key days'] = 'Ziel: # h # vor Schlüsseltagen';
  // readiness (B92): sleep as "# h #", the action lines of the contributors and the hero
  o['A bit under # h #'] = 'Etwas unter # h #'; o['#-day average # h #'] = '#-Tage-Schnitt # h #'; o['Short all week: #-day average # h #'] = 'Die ganze Woche kurz: #-Tage-Schnitt # h #';
  o['Sleep last night # h # (#-day average # h #)'] = 'Schlaf letzte Nacht # h # (#-Tage-Schnitt # h #)';
  o['Keep hard work light until your HRV is back in range'] = 'Halte harte Einheiten leicht, bis deine HRV wieder im Bereich ist'; o['Take it easy until your HRV is back in range'] = 'Nimm es locker, bis deine HRV wieder im Bereich ist';
  o['One night counts less than the week: watch the next days'] = 'Eine Nacht zählt weniger als die Woche: Beobachte die nächsten Tage';
  o['Keep today easy and check again tomorrow'] = 'Halte den Tag locker und schau morgen noch einmal nach'; o['Go easy or rest today'] = 'Mach es heute locker oder ruh dich aus';
  o['Aim for an early night'] = 'Geh heute früh schlafen'; o['Protect tonight\'s sleep and keep today easy'] = 'Schütze deinen Schlaf heute Nacht und halte den Tag locker';
  o['No change to today\'s plan'] = 'Keine Änderung am heutigen Plan'; o['Keep today easy'] = 'Halte den Tag locker';
  o['Train as planned'] = 'Trainiere wie geplant'; o['Keep today easier than planned'] = 'Halte den Tag lockerer als geplant'; o['Take an easy day or rest'] = 'Mach einen lockeren Tag oder ruh dich aus';
  // an extra "# HRV and Resting heart rate are off" cause (one line of the morning brief) and its siblings
  const CR = { sleep: ['Sleep', 'Schlaf'], hrv: ['HRV', 'HRV'], rhr: ['Resting heart rate', 'Ruhepuls'] };
  for (const [a, b] of [['sleep', 'hrv'], ['sleep', 'rhr'], ['hrv', 'rhr']]) o[`${CR[a][0]} and ${CR[b][0]} are off`] = `${CR[a][1]} und ${CR[b][1]} sind auffällig`;
  // session names that can be moved or left out (accusative with article for "no room left for …")
  const NM = [['Threshold intervals', 'die Schwellenintervalle'], ['VO#max intervals', 'die VO#max-Intervalle'], ['Sweet spot', 'den Sweet Spot'], ['#/# run intervals', 'die #/#-Laufintervalle'],
              // session formats (variety)
              ['VO#max #/#s', 'die VO#max-Intervalle #/#'], ['VO#max hard starts', 'die VO#max-Intervalle mit hartem Start'], ['VO#max mixed set', 'die VO#max-Mischintervalle'],
              ['VO#max pyramid', 'die VO#max-Pyramidenintervalle'], ['Threshold over-unders', 'die Schwellen-Over-Unders'], ['Threshold #-#-#', 'die Schwellenblöcke #-#-#'],
              ['Threshold #-#', 'die Schwellenblöcke #-#'], ['Threshold #-#-#-#', 'die Schwellenblöcke #-#-#-#'],
              ['Threshold with surges', 'die Schwellenintervalle mit Antritten'], ['Above-threshold intervals', 'die Überschwellen-Intervalle'],
              ['Sweet spot with bursts', 'den Sweet Spot mit Spurts'], ['Progressive sweet spot', 'den Sweet Spot mit Steigerung'],
              ['VO#max with kicks', 'die VO#max-Intervalle mit Schlussspurt'], ['VO#max descending', 'die VO#max-Stufenintervalle'],
              ['Threshold into VO#max', 'die Schwellen- und VO#max-Intervalle'], ['Threshold progressive blocks', 'die Schwellenblöcke mit Steigerung'],
              ['Threshold criss-cross', 'die Schwellen-Wechselintervalle'], ['Tempo to threshold', 'die Tempo-Schwellen-Blöcke'],
              ['Threshold with a VO#max finisher', 'die Schwellenintervalle mit VO#max-Finale'], ['Tempo and sweet spot changes', 'den Tempo-Sweet-Spot-Wechsel'],
              ['Low-cadence sweet spot', 'den Sweet Spot mit niedriger Trittfrequenz'], ['Sweet spot with a threshold finish', 'den Sweet Spot mit Schwellenfinale'],
              ['Anaerobic intervals', 'die anaeroben Intervalle'], ['VO#max repeats', 'die VO#max-Wiederholungen'], ['Tempo run', 'den Tempolauf'], ['Hill repeats', 'die Bergsprints'],
              // B90 follow-up: gravel and anaerobic formats
              ['Sweet spot into surges', 'den Sweet Spot mit Antritten danach'], ['Anaerobic sets', 'die anaeroben Serien'], ['Attack and hold', 'die Attacken mit Halten'],
              ['Anaerobic descending', 'die anaeroben Stufenintervalle'], ['Anaerobic pyramid', 'die anaerobe Pyramide']];
  for (const [a, av] of NM) {
    o[`No room left for the ${a} without stacking hard days`] = `Kein Platz mehr für ${av}, ohne harte Tage zu stapeln`;
    for (const [b, bv] of NM) if (a !== b) o[`No room left for the ${a} and ${b} without stacking hard days`] = `Kein Platz mehr für ${av} und ${bv}, ohne harte Tage zu stapeln`;
  }
  const RI = [['#/# run intervals', 'die #/#-Laufintervalle']];
  for (const [b, bv] of RI) for (const [a, lg, lgv] of [['ride', 'Long ride', 'Lange Fahrt'], ['run', 'Long run', 'Langer Lauf']]) {
    o[`${lg} moved here to make room for the ${b} on § # µ`] = `${lgv} hierher verschoben, um Platz für ${bv} am § # µ zu schaffen`;
    o[`${lg} moved to § # µ to make room for the ${b}`] = `${lgv} auf § # µ verschoben, um Platz für ${bv} zu schaffen`;
  }
  o['If you feel good, put a short version into the long run on § # µ: after a #-min warm-up, # × # min hard with # min easy, then run the rest in Z#'] =
    'Wenn du dich gut fühlst, baue eine kurze Version in den langen Lauf am § # µ ein: nach # min Einlaufen # × # min hart mit # min locker, den Rest dann in Z# laufen';
  o['If you feel good, put a short version into the long ride on § # µ: after a #-min warm-up, # × # min hard with # min easy, then ride the rest in Z#'] =
    'Wenn du dich gut fühlst, baue eine kurze Version in die lange Fahrt am § # µ ein: nach # min Einfahren # × # min hart mit # min locker, den Rest dann in Z# fahren';
  const v2 = t => t.replace(/VO2max/g, 'VO#max');
  // Session formats (variety): names, labels, why sentences, descriptions
  Object.assign(o, {
    'Long intervals': 'Lange Intervalle', 'Hard starts': 'Harte Starts', 'Mixed set': 'Gemischter Block', 'Pyramid': 'Pyramide',
    'Long blocks': 'Lange Blöcke', 'Over-unders': 'Over-Unders', 'Descending blocks': 'Absteigende Blöcke', 'Surges': 'Antritte',
    'Short reps above threshold': 'Kurze Intervalle über der Schwelle', 'Steady': 'Gleichmäßig', 'Bursts': 'Spurts', 'Progressive': 'Mit Steigerung',
    'your race has short climbs and attacks': 'dein Rennen hat kurze Anstiege und Attacken', 'your race has long climbs': 'dein Rennen hat lange Anstiege',
    'your race asks for long, steady power': 'dein Rennen verlangt lange, gleichmäßige Leistung', 'your race is long and mostly steady': 'dein Rennen ist lang und meist gleichmäßig',
    'your #-min power is the limiter': 'deine #-min-Leistung ist der limitierende Faktor',
    'your #-min power is strong, threshold is the limiter': 'deine #-min-Leistung ist stark, die Schwelle ist der limitierende Faktor',
    'your power fades late in long rides': 'deine Leistung lässt spät in langen Fahrten nach', 'base phase, aerobic work first': 'Grundlagenphase, zuerst aerobe Arbeit',
    'taper, the format you know': 'Tapering, das bekannte Format', "this week's turn in the rotation": 'diese Woche an der Reihe',
    '# min warm-up, # efforts of # min at #–# bpm (RPE #–#), each on a steady climb or flat road, with # min easy riding between, # min cool-down':
      '# min Einfahren, # Belastungen à # min bei #–# bpm (RPE #–#), jeweils an einem gleichmäßigen Anstieg oder auf flacher Straße, dazwischen # min locker rollen, # min Ausfahren',
    '# min warm-up, # min at #–# W, # min at #–# W and # min at #–# W, # min easy after each, # min cool-down':
      '# min Einfahren, # min bei #–# W, # min bei #–# W und # min bei #–# W, nach jedem Block # min locker, # min Ausfahren',
    '# min warm-up, # min at #–# bpm (RPE #–#), # min at #–# bpm (RPE #) and # min at #–# bpm (RPE #–#), # min easy after each, # min cool-down':
      '# min Einfahren, # min bei #–# bpm (RPE #–#), # min bei #–# bpm (RPE #) und # min bei #–# bpm (RPE #–#), nach jedem Block # min locker, # min Ausfahren',
    '# min warm-up, # sets of # × (# s hard (RPE #–#), # s easy) with # min easy between sets, # min cool-down':
      '# min Einfahren, # Serien à # × (# s hart (RPE #–#), # s locker), zwischen den Serien # min locker, # min Ausfahren',
    '# min warm-up, # × # min at #–# W with a # s burst at #–# W every # min, # min easy between, # min cool-down':
      '# min Einfahren, # × # min bei #–# W mit einem #-s-Spurt bei #–# W alle # min, dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min at #–# W with a # s surge at #–# W every # min, # min easy between, # min cool-down':
      '# min Einfahren, # × # min bei #–# W mit einem #-s-Antritt bei #–# W alle # min, dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min at #–# bpm (RPE #) with # min easy, # min cool-down': '# min Einfahren, # × # min bei #–# bpm (RPE #), dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min at #–# bpm (RPE #–#) with # min easy, # min cool-down': '# min Einfahren, # × # min bei #–# bpm (RPE #–#), dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min at #–# bpm (RPE #) with a # s burst a little harder (RPE #) every # min, # min easy between, # min cool-down':
      '# min Einfahren, # × # min bei #–# bpm (RPE #) mit einem #-s-Spurt etwas härter (RPE #) alle # min, dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min at #–# bpm (RPE #, comfortably hard) with a # s surge hard (RPE #–#) every # min, # min easy between, # min cool-down':
      '# min Einfahren, # × # min bei #–# bpm (RPE #, angenehm hart) mit einem #-s-Antritt hart (RPE #–#) alle # min, dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min building up: first half at #–# W, second half at #–# W, with # min easy, # min cool-down':
      '# min Einfahren, # × # min mit Steigerung: erste Hälfte bei #–# W, zweite Hälfte bei #–# W, dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min building up: first half at #–# bpm (RPE #–#), second half at #–# bpm (RPE #–#), with # min easy, # min cool-down':
      '# min Einfahren, # × # min mit Steigerung: erste Hälfte bei #–# bpm (RPE #–#), zweite Hälfte bei #–# bpm (RPE #–#), dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min with a hard start: # min at #–# W, then at #–# W, with # min easy, # min cool-down':
      '# min Einfahren, # × # min mit hartem Start: # min bei #–# W, dann bei #–# W, dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min with a hard start: # min very hard (RPE #), then hard (RPE #), with # min easy, # min cool-down':
      '# min Einfahren, # × # min mit hartem Start: # min sehr hart (RPE #), dann hart (RPE #), dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × (# s hard (RPE #–#), # s easy), # min easy, then # × # min hard (RPE #–#) with # min easy, # min cool-down':
      '# min Einfahren, # × (# s hart (RPE #–#), # s locker), # min locker, dann # × # min hart (RPE #–#), dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × (# s at #–# W, # s easy), # min easy, then # × # min at #–# W with # min easy, # min cool-down':
      '# min Einfahren, # × (# s bei #–# W, # s locker), # min locker, dann # × # min bei #–# W, dazwischen # min locker, # min Ausfahren',
    '> # bpm by the end of the longer reps': '> # bpm am Ende der längeren Wiederholungen',
    'Build into each block over its first #–# min': 'Steigere dich in den ersten #–# min jedes Blocks in den Bereich',
    'Equal work and rest: hold the same power on every # s, from the first to the last': 'Belastung und Pause gleich lang: Halte in jedem #-s-Abschnitt dieselbe Leistung, vom ersten bis zum letzten',
    'Every set as strong as the first': 'Jede Serie so stark wie die erste',
    "Go by feel: heart rate can't follow efforts this short; it climbs over each set": 'Fahr nach Gefühl: Die Herzfrequenz kann so kurzen Belastungen nicht folgen; sie steigt über jede Serie an',
    'Heart rate barely moves on a # s surge: hold the range in between': 'Bei einem #-s-Antritt bewegt sich die Herzfrequenz kaum: Halte dazwischen den Bereich',
    'Heart rate climbs through each rep: reach the range by its second half': 'Die Herzfrequenz steigt in jeder Wiederholung: Erreiche den Bereich in ihrer zweiten Hälfte',
    'Heart rate lags behind the effort: go by feel on the short reps; it should pass # bpm by the end of the longer ones':
      'Die Herzfrequenz hinkt der Belastung hinterher: Fahr die kurzen Wiederholungen nach Gefühl; bei den längeren sollte sie bis zum Ende über # bpm steigen',
    'Heart rate lags behind the effort: it should pass # bpm by the end of each rep': 'Die Herzfrequenz hinkt der Belastung hinterher: Sie sollte bis zum Ende jeder Wiederholung über # bpm steigen',
    'Longer efforts with short rests: the last ones get hard, keep them even': 'Längere Belastungen mit kurzen Pausen: Die letzten werden hart, fahr sie trotzdem gleichmäßig',
    'Pace the long reps in the middle so the way down is as strong as the way up': 'Teile dir die langen Wiederholungen in der Mitte so ein, dass der Weg nach unten so stark ist wie der nach oben',
    'Settle back to threshold straight after each surge, like closing a gap and holding the pace': 'Geh nach jedem Antritt sofort zurück auf Schwelle, wie beim Zufahren einer Lücke mit anschließendem Tempo-Halten',
    'Short bursts in a steady effort, like a rise in the road': 'Kurze Spurts in einer gleichmäßigen Belastung, wie an einer kleinen Steigung',
    'Shorter blocks, higher targets: finish the last one strongest': 'Kürzere Blöcke, höhere Ziele: Fahr den letzten am stärksten',
    'Slightly above threshold with short rests: hard, but every rep should be even': 'Knapp über der Schwelle mit kurzen Pausen: hart, aber jede Wiederholung sollte gleichmäßig sein',
    'Start controlled and finish each block at the top of the range': 'Starte kontrolliert und beende jeden Block am oberen Ende des Bereichs',
    'The #/#s open the session and the longer reps finish it, like attacks followed by a hard climb': 'Die #/# eröffnen die Einheit, die längeren Wiederholungen schließen sie ab, wie Attacken vor einem harten Anstieg',
    'The hard start gets you to full effort fast; then hold the rest of the rep steady': 'Der harte Start bringt dich schnell auf volle Belastung; den Rest der Wiederholung dann gleichmäßig halten',
    'The overs build up fatigue; the unders teach you to clear it while still riding hard': 'Die Overs bauen Ermüdung auf; in den Unders lernst du, sie abzubauen, während du weiter hart fährst',
    'The short rests keep you working near your limit for the whole set': 'Die kurzen Pausen halten dich die ganze Serie über nah an deiner Grenze',
    'by feel (RPE #–# on the efforts)': 'nach Gefühl (RPE #–# bei den Belastungen)', 'by feel: it lags on short efforts': 'nach Gefühl: Sie hinkt bei kurzen Belastungen hinterher',
    '# × # min hard starts': '# × # min mit hartem Start', '# × # min with surges': '# × # min mit Antritten', '# × # min progressive': '# × # min mit Steigerung',
  });
  // descending blocks of 2 to 4 blocks (power and heart rate), over-unders with a short over (session variants)
  for (const n of [2, 3, 4]) {
    const W = Array(n).fill('# min at #–# W'), Wd = Array(n).fill('# min bei #–# W');
    const j = (a, und) => a.slice(0, -1).join(', ') + ` ${und} ` + a[a.length - 1];
    o[`# min warm-up, ${j(W, 'and')}, # min easy after each, # min cool-down`] = `# min Einfahren, ${j(Wd, 'und')}, nach jedem Block # min locker, # min Ausfahren`;
    const R = ['(RPE #–#)', '(RPE #–#)', '(RPE #)', '(RPE #–#)'].slice(-n), H = R.map(r => `# min at #–# bpm ${r}`), Hd = R.map(r => `# min bei #–# bpm ${r}`);
    o[`# min warm-up, ${j(H, 'and')}, # min easy after each, # min cool-down`] = `# min Einfahren, ${j(Hd, 'und')}, nach jedem Block # min locker, # min Ausfahren`;
  }
  o['# min warm-up, # × # min over-unders (# × # min at #–# W, # s at #–# W) with # min easy, # min cool-down'] = '# min Einfahren, # × # min Over-Unders (# × # min bei #–# W, # s bei #–# W), dazwischen # min locker, # min Ausfahren';
  o['# min warm-up, # × # min over-unders (# × # min at #–# bpm (RPE #, comfortably hard), # s a little harder (RPE #)) with # min easy, # min cool-down'] = '# min Einfahren, # × # min Over-Unders (# × # min bei #–# bpm (RPE #, angenehm hart), # s etwas härter (RPE #)), dazwischen # min locker, # min Ausfahren';
  // the formats added for a larger pool
  Object.assign(o, {
    'Kicks': 'Schlussspurts', 'Descending reps': 'Absteigende Wiederholungen', 'Threshold into VO2max': 'Schwelle und VO2max', 'Progressive blocks': 'Blöcke mit Steigerung',
    'Criss-cross': 'Wechselintervalle', 'Tempo to threshold': 'Tempo bis Schwelle', 'VO2max finisher': 'VO2max-Finale', 'Tempo changes': 'Tempowechsel',
    'Low cadence': 'Niedrige Trittfrequenz', 'Threshold finish': 'Schwellenfinale',
    '# min warm-up, # min at #–# W, # min easy, then # × # min at #–# W with # min easy, # min cool-down': '# min Einfahren, # min bei #–# W, # min locker, dann # × # min bei #–# W, dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # min at #–# bpm (RPE #), # min easy, then # × # min hard (RPE #–#) with # min easy, # min cool-down': '# min Einfahren, # min bei #–# bpm (RPE #), # min locker, dann # × # min hart (RPE #–#), dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # sets of # × (# min at #–# W, # min easy) with # min easy between sets, # min cool-down': '# min Einfahren, # Serien à # × (# min bei #–# W, # min locker), zwischen den Serien # min locker, # min Ausfahren',
    '# min warm-up, # sets of # × (# min hard (RPE #–#), # min easy) with # min easy between sets, # min cool-down': '# min Einfahren, # Serien à # × (# min hart (RPE #–#), # min locker), zwischen den Serien # min locker, # min Ausfahren',
    '# min warm-up, # × # min alternating # min at #–# W and # min at #–# W, with # min easy, # min cool-down': '# min Einfahren, # × # min im Wechsel # min bei #–# W und # min bei #–# W, dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min alternating # min at #–# bpm (RPE #–#) and # min at #–# bpm (RPE #–#), with # min easy, # min cool-down': '# min Einfahren, # × # min im Wechsel # min bei #–# bpm (RPE #–#) und # min bei #–# bpm (RPE #–#), dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min at #–# W with # min easy, then # × # min at #–# W with # min easy, # min cool-down': '# min Einfahren, # × # min bei #–# W mit # min locker, dann # × # min bei #–# W mit # min locker, # min Ausfahren',
    '# min warm-up, # × # min at #–# bpm (RPE #) with # min easy, then # × # min hard (RPE #–#) with # min easy, # min cool-down': '# min Einfahren, # × # min bei #–# bpm (RPE #) mit # min locker, dann # × # min hart (RPE #–#) mit # min locker, # min Ausfahren',
    '# min warm-up, # × # min at #–# W, the last # s as a kick at #–# W, with # min easy, # min cool-down': '# min Einfahren, # × # min bei #–# W, die letzten # s als Schlussspurt bei #–# W, dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min hard (RPE #), the last # s as a kick all out (RPE #), with # min easy, # min cool-down': '# min Einfahren, # × # min hart (RPE #), die letzten # s als Schlussspurt mit allem, was geht (RPE #), dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min at #–# bpm (RPE #) at #–# rpm, seated, with # min easy, # min cool-down': '# min Einfahren, # × # min bei #–# bpm (RPE #) mit #–# U/min, im Sitzen, dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min building up in thirds (# min at #–# W, # min at #–# W, # min at #–# W) with # min easy, # min cool-down': '# min Einfahren, # × # min in Dritteln steigernd (# min bei #–# W, # min bei #–# W, # min bei #–# W), dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min building up in thirds (# min at #–# bpm (RPE #–#), # min at #–# bpm (RPE #), # min at #–# bpm (RPE #–#)) with # min easy, # min cool-down': '# min Einfahren, # × # min in Dritteln steigernd (# min bei #–# bpm (RPE #–#), # min bei #–# bpm (RPE #), # min bei #–# bpm (RPE #–#)), dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min criss-cross (# × # min at #–# W, # min at #–# W) with # min easy, # min cool-down': '# min Einfahren, # × # min Wechselintervalle (# × # min bei #–# W, # min bei #–# W), dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min criss-cross (# × # min at #–# bpm (RPE #), # min at #–# bpm (RPE #–#)) with # min easy, # min cool-down': '# min Einfahren, # × # min Wechselintervalle (# × # min bei #–# bpm (RPE #), # min bei #–# bpm (RPE #–#)), dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min: # min at #–# W, then # min at #–# W, with # min easy, # min cool-down': '# min Einfahren, # × # min: # min bei #–# W, dann # min bei #–# W, dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min: # min at #–# bpm (RPE #), then # min at #–# bpm (RPE #–#), with # min easy, # min cool-down': '# min Einfahren, # × # min: # min bei #–# bpm (RPE #), dann # min bei #–# bpm (RPE #–#), dazwischen # min locker, # min Ausfahren',
    '# min warm-up, # × # min: # min at #–# bpm (RPE #–#), then # min at #–# bpm (RPE #–#), with # min easy, # min cool-down': '# min Einfahren, # × # min: # min bei #–# bpm (RPE #–#), dann # min bei #–# bpm (RPE #–#), dazwischen # min locker, # min Ausfahren',
    '#–# bpm, then > # bpm': '#–# bpm, dann > # bpm',
    'A long steady effort that finishes at threshold, like the end of a long climb': 'Eine lange gleichmäßige Belastung, die an der Schwelle endet, wie das Ende eines langen Anstiegs',
    'Big gear, seated and smooth, like a long climb': 'Großer Gang, im Sitzen und rund, wie an einem langen Anstieg',
    'Each block steps up in thirds: start just under threshold and finish just over it': 'Jeder Block steigt in Dritteln: knapp unter der Schwelle beginnen und knapp darüber enden',
    'Heart rate follows the changes slowly: keep it in the range overall': 'Die Herzfrequenz folgt den Wechseln langsam: Halte sie insgesamt im Bereich',
    'Hold the rep steady, then kick for the line at the end, like a sprint after a hard climb': 'Halte die Wiederholung gleichmäßig und spurte am Ende, wie ein Sprint nach einem harten Anstieg',
    'One long effort that switches between sweet spot and just above threshold: settle quickly after each change': 'Eine lange Belastung, die zwischen Sweet Spot und knapp über der Schwelle wechselt: Finde nach jedem Wechsel schnell deinen Rhythmus',
    'One minute on, one minute off: even power on every rep, from the first to the last': 'Eine Minute an, eine Minute locker: gleiche Leistung bei jeder Wiederholung, von der ersten bis zur letzten',
    'Shorter reps, higher targets: the last ones are the hardest, so start controlled': 'Kürzere Wiederholungen, höhere Ziele: Die letzten sind die härtesten, also starte kontrolliert',
    'Sweet spot that finishes at threshold: the last minutes of each block are the hardest': 'Sweet Spot, der an der Schwelle endet: Die letzten Minuten jedes Blocks sind die härtesten',
    'Tempo and sweet spot in turns: change pace smoothly and keep pedalling steady': 'Tempo und Sweet Spot im Wechsel: Wechsle das Tempo rund und tritt gleichmäßig weiter',
    'The VO2max reps are by feel at first; heart rate should pass # bpm by the end of each': 'Die VO2max-Wiederholungen anfangs nach Gefühl; die Herzfrequenz sollte bis zum Ende jeder Wiederholung über # bpm steigen',
    'The threshold block tires you first, the VO2max reps then ask for power on tired legs': 'Der Schwellenblock ermüdet dich zuerst, die VO2max-Wiederholungen verlangen dann Leistung auf müden Beinen',
    'Threshold first, then a few hard minutes on tired legs, like a race finale': 'Erst Schwelle, dann ein paar harte Minuten auf müden Beinen, wie im Finale eines Rennens',
    '# × # min with a kick': '# × # min mit Schlussspurt', '# × # min criss-cross': '# × # min Wechselintervalle', '# × # min tempo / sweet spot': '# × # min Tempo / Sweet Spot',
    '# × # min with a threshold finish': '# × # min mit Schwellenfinale', '# × # min at #–# rpm': '# × # min mit #–# U/min', '# × # min + # × # min': '# × # min + # × # min',
    '# min + # × # min': '# min + # × # min', '# × # min progressive': '# × # min mit Steigerung',
  });
  for (let n = 2; n <= 7; n++) for (const pre of ['', '# × ']) {     // descending VO2max reps (and rounds of them)
    const P = Array(n).fill('#').join('-'), pd = pre ? '# × ' : '';
    o[`# min warm-up, ${pre}${P} min with rising targets: the first at #–# W, the last at #–# W, # min easy after each, # min cool-down`] =
      `# min Einfahren, ${pd}${P} min mit steigenden Zielen: die erste bei #–# W, die letzte bei #–# W, nach jeder # min locker, # min Ausfahren`;
    o[`# min warm-up, ${pre}${P} min with rising targets: the first hard (RPE #), the last very hard (RPE #), # min easy after each, # min cool-down`] =
      `# min Einfahren, ${pd}${P} min mit steigenden Zielen: die erste hart (RPE #), die letzte sehr hart (RPE #), nach jeder # min locker, # min Ausfahren`;
    o[`${P} min`] = `${P} min`;
  }
  for (let n = 3; n <= 11; n += 2) {                            // pyramids of 3 to 11 reps
    const P = Array(n).fill('#').join('-');
    o[`# min warm-up, a pyramid of ${P} min at #–# W, each rep followed by the same time easy, # min cool-down`] = `# min Einfahren, eine Pyramide aus ${P} min bei #–# W, nach jeder Wiederholung genauso lange locker, # min Ausfahren`;
    o[`# min warm-up, a pyramid of ${P} min hard (RPE #–#), each rep followed by the same time easy, # min cool-down`] = `# min Einfahren, eine Pyramide aus ${P} min hart (RPE #–#), nach jeder Wiederholung genauso lange locker, # min Ausfahren`;
    o[`${P} min pyramid`] = `${P} min Pyramide`;
  }
  // B90 follow-up: the gravel (GRV) and anaerobic (AN) formats: whole description sentences per target form, names, tails
  {
    const W = ['at #–# W', 'bei #–# W'], HB = ['at #–# bpm (RPE #–#)', 'bei #–# bpm (RPE #–#)'], HD = ['hard (RPE #)', 'hart (RPE #)'], VH = ['very hard (RPE #)', 'sehr hart (RPE #)'];
    const AO = ['all out (RPE #)', 'mit allem, was geht (RPE #)'], LH = ['a little harder (RPE #)', 'etwas härter (RPE #)'];
    const S = (m, md) => { o[`# min warm-up, ${m}, # min cool-down`] = `# min Einfahren, ${md}, # min Ausfahren`; };
    for (const [a, ad] of [W, HB]) S(`# × # min ${a} at #–# rpm, seated, with # min easy`, `# × # min ${ad} mit #–# U/min, im Sitzen, dazwischen # min locker`);
    for (const [a, ad] of [W, HD, VH]) S(`# sets of # × (# s ${a}, # s easy) with # min easy between sets`, `# Serien à # × (# s ${ad}, # s locker), zwischen den Serien # min locker`);
    for (const [k, kd] of [['surge', 'Antritt'], ['sprint', 'Sprint']]) for (const [a, ad, b, bd] of [[...W, ...W], [...HB, ...LH]])
      for (const [r, rd, e, ed] of [['# × ', '# × ', '# min easy between', 'dazwischen # min locker'], ['', '', 'then # min easy', 'danach # min locker']])
        S(`${r}# min ${a} with a # s ${k} ${b} every # min, ${e}`, `${rd}# min ${ad} mit einem #-s-${kd} ${bd} alle # min, ${ed}`);
    for (const [a, ad, b, bd] of [[...W, ...W], [...HB, ...HD]]) {
      S(`# × (# min ${a} straight into # × (# s ${b}, # s easy)) with # min easy`, `# × (# min ${ad}, direkt danach # × (# s ${bd}, # s locker)), dazwischen # min locker`);
      S(`# min ${a} straight into # × (# s ${b}, # s easy), then # min easy`, `# min ${ad}, direkt danach # × (# s ${bd}, # s locker), danach # min locker`);
    }
    for (const u of ['s', 'min']) for (const [a, ad] of [W, VH]) S(`# × # ${u} ${a} with # min easy`, `# × # ${u} ${ad}, dazwischen # min locker`);
    for (const [a, ad] of [W, VH]) S(`# efforts of # min ${a}, each on a steady climb or flat road, with # min easy riding between`,
      `# Belastungen à # min ${ad}, jeweils an einem gleichmäßigen Anstieg oder auf flacher Straße, dazwischen # min locker rollen`);
    for (const [a, ad, b, bd] of [[...W, ...W], [...VH, ...HB]]) S(`# × # min: a # s attack ${a}, then hold ${b}, with # min easy`, `# × # min: # s Attacke ${ad}, dann halten ${bd}, dazwischen # min locker`);
    for (const [a, ad, b, bd] of [[...W, ...W], [...VH, ...AO]]) for (const [r, rd] of [['', ''], ['# × ', '# × ']]) {
      for (let n = 2; n <= 5; n++) { const P = Array(n).fill('#').join('-');
        S(`${r}${P} s with rising targets: the first ${a}, the last ${b}, # min easy after each`, `${rd}${P} s mit steigenden Zielen: die erste ${ad}, die letzte ${bd}, nach jeder # min locker`); }
      for (const n of [3, 5, 7]) { const P = Array(n).fill('#').join('-');
        S(`${r}a ${P} s pyramid: the shortest ${a}, the longest ${b}, # min easy after each`, `${rd}eine Pyramide aus ${P} s: die kürzeste ${ad}, die längste ${bd}, nach jeder # min locker`);
        o[`${r}${P} s pyramid`] = `${rd}${P} s Pyramide`; }
    }
    for (let n = 2; n <= 5; n++) for (const r of ['', '# × ']) o[`${r}${Array(n).fill('#').join('-')} s`] = `${r}${Array(n).fill('#').join('-')} s`;
    Object.assign(o, {
      'Sweet spot into surges': 'Sweet Spot mit Antritten danach', 'Anaerobic sets': 'Anaerobe Serien', 'Attack and hold': 'Attacke und halten',
      'Anaerobic descending': 'Anaerobe Stufenintervalle', 'Anaerobic pyramid': 'Anaerobe Pyramide',
      '#/# surges': '#/#-Antritte', 'Tempo surges': 'Tempo-Antritte', 'Surge sets': 'Antritt-Serien', 'Surges on tired legs': 'Antritte auf müden Beinen',
      'Full recovery': 'Volle Erholung', 'Short sprints': 'Kurze Sprints', 'Short sets': 'Kurze Serien', 'Descending efforts': 'Absteigende Belastungen',
      '# × # min tempo with surges every # min': '# × # min Tempo mit Antritten alle # min', '# × # min with sprints every # min': '# × # min mit Sprints alle # min',
      '# × (# min + # × #/# s)': '# × (# min + # × #/# s)', '# × # min: # s attack, then hold': '# × # min: # s Attacke, dann halten',
      "Go by feel: heart rate can't catch up in efforts this short": 'Fahr nach Gefühl: Die Herzfrequenz kommt bei so kurzen Belastungen nicht hinterher',
      'Go by feel on the attack; heart rate catches up during the hold': 'Fahr die Attacke nach Gefühl; die Herzfrequenz holt beim Halten auf',
      '#–# bpm on the hold': '#–# bpm beim Halten',
      'Short efforts with short rests, like repeated attacks': 'Kurze Belastungen mit kurzen Pausen, wie wiederholte Attacken',
      'Attack hard, then hold just above threshold, like bridging to a group and staying with it': 'Attackiere hart und halte dann knapp über der Schwelle, wie beim Sprung zu einer Gruppe, an der du dranbleibst',
      'The sweet spot tires you first, then the surges come on tired legs, like the end of a long gravel race': 'Der Sweet Spot ermüdet dich zuerst, dann kommen die Antritte auf müden Beinen, wie am Ende eines langen Gravel-Rennens',
      "Your fatigue resistance is low (after # kJ you hold #% of your best #-min power), so surges and the long ride's late efforts come first":
        'Deine Ermüdungsresistenz ist niedrig (nach # kJ hältst du #% deiner besten #-min-Leistung), deshalb kommen Antritte und die späten Belastungen der langen Fahrt zuerst',
      "Your fatigue resistance is fair (after # kJ you hold #% of your best #-min power), so surges and the long ride's late efforts come first":
        'Deine Ermüdungsresistenz ist mittel (nach # kJ hältst du #% deiner besten #-min-Leistung), deshalb kommen Antritte und die späten Belastungen der langen Fahrt zuerst',
    });
    for (const [e, d] of [['Low-cadence torque', 'Kraft bei niedriger Trittfrequenz'], ['Tempo with surges', 'Tempo mit Antritten'], ['Sweet spot into surges', 'Sweet Spot mit Antritten danach'],
                          ['Anaerobic sets', 'Anaerobe Serien'], ['Attack and hold', 'Attacke und halten'], ['Anaerobic descending', 'Anaerobe Stufenintervalle'], ['Anaerobic pyramid', 'Anaerobe Pyramide']])
      o[`${e} (short)`] = `${d} (kurz)`;
    // compliance lines name the session in lower case
    for (const [e, d] of [['low-cadence torque', 'Kraft bei niedriger Trittfrequenz'], ['tempo with surges', 'Tempo mit Antritten'], ['sweet spot with sprints', 'Sweet Spot mit Sprints'],
                          ['sweet spot into surges', 'Sweet Spot mit Antritten danach'], ['gravel surges #/#', 'Gravel-Antritte #/#'], ['anaerobic intervals', 'anaerobe Intervalle'],
                          ['anaerobic sets', 'anaerobe Serien'], ['attack and hold', 'Attacke und halten'], ['anaerobic descending', 'anaerobe Stufenintervalle'], ['anaerobic pyramid', 'anaerobe Pyramide']])
      for (const [x, xd] of [['', ''], [' (short)', ' (kurz)']]) o[`# of # min, but the ride was too easy for ${e}${x} (IF #)`] = `# von # min, aber die Fahrt war zu locker für ${d}${xd} (IF #)`;
  }
  // the new session names in every sentence that names a session: variants of the sentences with the classic names,
  // kept only where the German has the name at the same place among the numbers (the numbers fill in order)
  const VAR = [['VO#max intervals', 'VO#max-Intervalle', [['VO#max #/#s', 'VO#max-Intervalle #/#'], ['VO#max hard starts', 'VO#max-Intervalle mit hartem Start'],
                 ['VO#max mixed set', 'VO#max-Mischintervalle'], ['VO#max pyramid', 'VO#max-Pyramidenintervalle'], ['VO#max with kicks', 'VO#max-Intervalle mit Schlussspurt'],
                 ['VO#max descending', 'VO#max-Stufenintervalle'], ['Threshold into VO#max', 'Schwellen- und VO#max-Intervalle']]],
               ['Threshold intervals', 'Schwellenintervalle', [['Threshold over-unders', 'Schwellen-Over-Unders'], ['Threshold #-#-#', 'Schwellenblöcke #-#-#'],
                 ['Threshold #-#', 'Schwellenblöcke #-#'], ['Threshold #-#-#-#', 'Schwellenblöcke #-#-#-#'], ['Threshold progressive blocks', 'Schwellenblöcke mit Steigerung'],
                 ['Threshold criss-cross', 'Schwellen-Wechselintervalle'], ['Tempo to threshold', 'Tempo-Schwellen-Blöcke'], ['Threshold with a VO#max finisher', 'Schwellenintervalle mit VO#max-Finale'],
                 ['Threshold with surges', 'Schwellenintervalle mit Antritten'], ['Above-threshold intervals', 'Überschwellen-Intervalle']]],
               ['Sweet spot', 'Sweet Spot', [['Sweet spot with bursts', 'Sweet Spot mit Spurts'], ['Progressive sweet spot', 'Sweet Spot mit Steigerung'],
                 ['Tempo and sweet spot changes', 'Tempo-Sweet-Spot-Wechsel'], ['Low-cadence sweet spot', 'Sweet Spot mit niedriger Trittfrequenz'],
                 ['Sweet spot with a threshold finish', 'Sweet Spot mit Schwellenfinale']]],
               ['Anaerobic intervals', 'Anaerobe Intervalle', [['Anaerobic sets', 'Anaerobe Serien'], ['Attack and hold', 'Attacke und halten'],
                 ['Anaerobic descending', 'Anaerobe Stufenintervalle'], ['Anaerobic pyramid', 'Anaerobe Pyramide']]],
               ['Tempo with surges', 'Tempo mit Antritten', [['Sweet spot into surges', 'Sweet Spot mit Antritten danach']]]];
  const hashes = t => (t.match(/#/g) || []).length;
  const esc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (let pass = 0; pass < 2; pass++) {                       // two passes: sentences with two new names
  const src = { ..._DE_RAW, ...Object.fromEntries(Object.entries(o).map(([k, v]) => [v2(k), v2(v)])) };
  for (const [en, de, list] of VAR) for (const [E1, D1] of [[en, de], [en.charAt(0).toLowerCase() + en.slice(1), de]]) {
    const rx = new RegExp(`(^|[^A-Za-z-])${esc(E1)}(?![A-Za-z-])`), rd = new RegExp(`(^|[^A-Za-zÄÖÜäöüß-])${esc(D1)}(?![A-Za-zÄÖÜäöüß-])`);
    for (const k of Object.keys(src)) {
      const v = src[k], mk = rx.exec(k), md = typeof v === 'string' ? rd.exec(v) : null;
      if (!mk || !md || hashes(k.slice(0, mk.index)) !== hashes(v.slice(0, md.index))) continue;
      for (const [e2, d2] of list) {
        const e3 = E1 === en ? e2 : e2.charAt(0).toLowerCase() + e2.slice(1);
        const nk = k.slice(0, mk.index + mk[1].length) + e3 + k.slice(mk.index + mk[0].length);
        if (o[nk] === undefined && _DE_RAW[nk] === undefined) o[nk] = v.slice(0, md.index + md[1].length) + d2 + v.slice(md.index + md[0].length);
      }
    }
  }
  }
  // "Threshold into VO2max" is a VO2max session whose name does not start with VO2max, so sentences lower-case it
  for (const k of [...Object.keys(o), ...Object.keys(_DE_RAW)]) { const kk = v2(k);
    if (/(^|[^A-Za-z])Threshold into VO#max/.test(kk) && !/^Threshold into/.test(kk)) { const lk = kk.replace(/Threshold into VO#max/g, 'threshold into VO#max');
      if (o[lk] === undefined && _DE_RAW[lk] === undefined) o[lk] = o[k] !== undefined ? o[k] : _DE_RAW[k]; } }
  for (const k of Object.keys(o)) if (o[k] && _DE_RAW[v2(k)] === undefined) _DE_RAW[v2(k)] = v2(o[k]);
})();
// B91 run session formats: names, labels, why sentences, tails, and the pieces of the descriptions (a run description is
// translated piece by piece, split at ", "), then the new names in every sentence that names a run session
(() => {
  const o = {}, v2 = t => t.replace(/VO2max/g, 'VO#max');
  const AT = [['at #:#–#:# /km', 'in #:#–#:# /km'], ['at #–# bpm (RPE #)', 'bei #–# bpm (RPE #)'], ['at #–# bpm (RPE #–#)', 'bei #–# bpm (RPE #–#)'],
              ['at #+ bpm by the end of each rep (RPE #–#)', 'mit über # bpm am Ende jeder Wiederholung (RPE #–#)'], ['fast (RPE #–#)', 'schnell (RPE #–#)']];
  const PT = [['at #:#–#:# /km', 'in #:#–#:# /km'], ['(RPE #)', '(RPE #)'], ['at #–# bpm (RPE #)', 'bei #–# bpm (RPE #)']];
  const U = ['min', 's', 'm'], RP = [['', ''], ['# × ', '# × ']], J = [['', ''], [' with # min jog', ' mit # min Trabpause']];
  for (const [a, ad] of AT) {
    for (const u of U) {
      o[`# × # ${u} ${a} with # min jog`] = `# × # ${u} ${ad} mit # min Trabpause`;
      o[`then # × # ${u} ${a} with # min jog`] = `dann # × # ${u} ${ad} mit # min Trabpause`;
    }
    o[`# min continuous ${a}`] = `# min am Stück ${ad}`;
    o[`# sets of # × # m ${a} with # min jog`] = `# Serien zu # × # m ${ad} mit # min Trabpause`;
    o[`# × # min ${a} with only # min jog between`] = `# × # min ${ad} mit nur # min Trabpause dazwischen`;
  }
  for (const [r, rd] of RP) for (const [p, pd] of PT) for (const [q, qd] of PT) for (const u1 of ['min', 's']) for (const u2 of ['min', 's']) {
    for (const [j, jd] of J) {
      o[`${r}# min over-unders of # × (# ${u1} ${p} then # ${u2} ${q})${j}`] = `${rd}# min Over-Unders aus # × (# ${u1} ${pd} und # ${u2} ${qd})${jd}`;
      o[`${r}# min alternating # ${u1} ${p} and # ${u2} ${q}${j}`] = `${rd}# min im Wechsel # ${u1} ${pd} und # ${u2} ${qd}${jd}`;
      o[`${r}# min building up (# ${u1} ${p} then # ${u2} ${q})${j}`] = `${rd}# min steigernd (# ${u1} ${pd}, dann # ${u2} ${qd})${jd}`;
      o[`${r}# min ${p} with a # s pickup ${q} every # min${j}`] = `${rd}# min ${pd} mit einer #-s-Tempoverschärfung ${qd} alle # min${jd}`;
    }
    for (const [j, jd] of [['', ''], [' with # min jog between sets', ' mit # min Trabpause zwischen den Serien']])
      o[`${r}# × (# ${u1} ${p} then # ${u2} float ${q})${j}`] = `${rd}# × (# ${u1} ${pd}, dann # ${u2} im Fließtempo ${qd})${jd}`;
    o[`# hill circuits of # ${u1} hard uphill (RPE #) then # ${u2} steady ${q} on the way round`] = `# Bergrunden aus # ${u1} hart bergauf (RPE #) und # ${u2} gleichmäßig ${qd} auf dem Rückweg`;
  }
  for (const u of ['s', 'min']) {                              // 30/30s and 60/60s: the parts around the comma inside the brackets
    o[`# sets of # × (# ${u} fast`] = `# Serien zu # × (# ${u} schnell`; o[`# × (# ${u} fast`] = `# × (# ${u} schnell`;
    for (const [f, fd] of [['', ''], [' (fast = #:#–#:# /km)', ' (schnell = #:#–#:# /km)']]) for (const [j, jd] of [['', ''], [' with # min jog between sets', ' mit # min Trabpause zwischen den Serien']])
      o[`# ${u} jog)${f}${j}`] = `# ${u} traben)${fd}${jd}`;
    o[`# × # ${u} hard uphill (RPE #–#) on a short steep hill`] = `# × # ${u} hart bergauf (RPE #–#) an einem kurzen, steilen Anstieg`;
    o[`# × # ${u} strong uphill (RPE #–#) on a long steady hill`] = `# × # ${u} kräftig bergauf (RPE #–#) an einem langen, gleichmäßigen Anstieg`;
    o[`# × # ${u} hard uphill (RPE #) on a steady hill`] = `# × # ${u} hart bergauf (RPE #) an einem gleichmäßigen Anstieg`;
    o[`walk or jog back down (# ${u})`] = `zurück gehen oder traben (# ${u})`; o[`jog back down (# ${u})`] = `locker zurücktraben (# ${u})`;
    o[`# × # s hill sprints (RPE #) with a walk back down (# ${u})`] = `# × # s Bergsprints (RPE #), zurück gehen (# ${u})`;
    o[`then # × # ${u} hard uphill (RPE #) with a jog back down (# ${u})`] = `dann # × # ${u} hart bergauf (RPE #), locker zurücktraben (# ${u})`;
  }
  const DT = [['from #:#–#:# /km to #:#–#:# /km', 'von #:#–#:# /km bis #:#–#:# /km'], ['from hard (RPE #) to very hard (RPE #)', 'von hart (RPE #) bis sehr hart (RPE #)'],
              ['from #–# bpm (RPE #–#) to #–# bpm (RPE #–#)', 'von #–# bpm (RPE #–#) bis #–# bpm (RPE #–#)'], ['from #–# bpm (RPE #) to #–# bpm (RPE #–#)', 'von #–# bpm (RPE #) bis #–# bpm (RPE #–#)']];
  for (let n = 2; n <= 15; n++) {
    const P = Array(n).fill('#').join('-');
    for (const u of ['m', 'min']) {
      o[`a pyramid of ${P} ${u} at #:#–#:# /km`] = `eine Pyramide aus ${P} ${u} in #:#–#:# /km`;
      o[`a pyramid of ${P} ${u} from #:#–#:# /km on the longest reps to #:#–#:# /km on the shortest`] = `eine Pyramide aus ${P} ${u} von #:#–#:# /km bei den längsten bis #:#–#:# /km bei den kürzesten Wiederholungen`;
      o[`a pyramid of ${P} ${u} hard (RPE #–#) with the short reps fastest`] = `eine Pyramide aus ${P} ${u} hart (RPE #–#), die kurzen Wiederholungen am schnellsten`;
      for (const pre of ['', '# × ']) for (const [d, dd] of DT) o[`${pre}${P} ${u} getting faster ${d}`] = `${pre}${P} ${u} immer schneller ${dd}`;
      o[`${P} ${u} pyramid`] = `${P} ${u} Pyramide`; o[`${P} ${u}`] = `${P} ${u}`;
    }
    o[`${P} s hard uphill (RPE #) as a pyramid`] = `${P} s hart bergauf (RPE #) als Pyramide`;
    o[`${P} s hard uphill (RPE #) as a pyramid twice through`] = `${P} s hart bergauf (RPE #) als Pyramide, zweimal hintereinander`;
    o[`${P} s hill pyramid`] = `${P} s Bergpyramide`;
  }
  Object.assign(o, {
    '# min easy jog with # strides': '# min lockeres Einlaufen mit # Steigerungen', '# min easy jog': '# min lockeres Auslaufen', '# min more jog': '# min zusätzlich traben',
    '# min jog after each': 'nach jeder # min Trabpause', '# min jog between sets': '# min Trabpause zwischen den Serien',
    'jog half the rep time after each (at least # min)': 'nach jeder Wiederholung halb so lange traben (mindestens # min)',
    'jog back down after each (about one and a half times the climb)': 'nach jedem Anstieg locker zurücktraben (etwa anderthalbmal so lange wie der Anstieg)',
    '# min easy at the bottom after each': 'unten jeweils # min locker',
    'then # × # s strides (quick and relaxed) with # min walk or jog': 'dann # × # s Steigerungen (schnell und locker) mit # min Gehen oder Traben',
    // short labels of the steps
    '# hill circuits': '# Bergrunden', '# × # s sprints + # × # min': '# × # s Sprints + # × # min', '# × # × # m': '# × # × # m', '# × # m': '# × # m',
    '# × # m + # × # m': '# × # m + # × # m', '# m + # × # m': '# m + # × # m', '# min + # × # s': '# min + # × # s', '# × # min + # × # s': '# × # min + # × # s',
    '# min + # × # min': '# min + # × # min', '# × # × #/# s': '# × # × #/# s',
    '# min alternating': '# min im Wechsel', '# min building up': '# min steigernd', '# min over-unders': '# min Over-Unders', '# min with pickups': '# min mit Tempoverschärfungen',
    '# × # min alternating': '# × # min im Wechsel', '# × # min building up': '# × # min steigernd', '# × # min over-unders': '# × # min Over-Unders',
    '# × # min with pickups': '# × # min mit Tempoverschärfungen', '# × # × #/# s float': '# × # × #/# s im Fließtempo', '# × #/# s float': '# × #/# s im Fließtempo',
    // names, labels, why sentences, tails
    'Short VO2max repeats': 'VO2max-Kurzintervalle', 'Timed VO2max repeats': 'VO2max-Zeitintervalle', 'Run pyramid': 'Lauf-Pyramidenintervalle',
    'Descending VO2max repeats': 'VO2max-Stufenintervalle', 'Long VO2max repeats': 'VO2max-Langintervalle', 'Mixed VO2max repeats': 'VO2max-Mischintervalle',
    'VO2max float reps': 'VO2max-Fließintervalle', 'Threshold repeats': 'Schwellenwiederholungen', 'Continuous threshold run': 'Schwellen-Dauerblöcke',
    'Broken threshold run': 'Schwellen-Langblöcke', 'Run over-unders': 'Lauf-Over-Unders', 'Threshold and marathon pace': 'Schwellen-Marathon-Wechselintervalle',
    'Progression run to threshold': 'Steigerungsintervalle bis zur Schwelle', 'Descending threshold run': 'Schwellen-Stufenblöcke',
    'Threshold with a fast finish': 'Schwellenintervalle mit schnellem Finale', 'Tempo with marathon-pace blocks': 'Tempolauf mit Marathontempo-Blöcken',
    'Progression tempo run': 'Tempo-Steigerungslauf', 'Tempo with pickups': 'Tempolauf mit Tempoverschärfungen', 'Tempo repeats': 'Tempo-Intervalllauf',
    'Tempo with a threshold finish': 'Tempolauf mit Schwellenfinale', 'Tempo run and strides': 'Tempolauf mit Steigerungen', 'Cut-down tempo run': 'Tempo-Stufenlauf', 'Cut-downs': 'Stufen',
    'Each block a little shorter and a little faster: finish the last one at the top of the range': 'Jeder Block etwas kürzer und etwas schneller: Lauf den letzten am oberen Ende des Bereichs', 'Short hill repeats': 'Steilhang-Sprints',
    'Long hill repeats': 'Berg-Langintervalle', 'Hill sprints and repeats': 'Bergsprints und -intervalle', 'Hill circuits': 'Bergrunden', 'Hill pyramid': 'Berg-Pyramidenintervalle',
    'Track reps': 'Bahnintervalle', '30/30s': '30/30', '60/60s': '60/60', 'Short reps': 'Kurze Wiederholungen', 'Timed reps': 'Wiederholungen nach Zeit',
    'Long reps': 'Lange Wiederholungen', 'Float reps': 'Fließpausen', 'Cruise intervals': 'Schwellenintervalle (Lauf)', 'Distance reps': 'Wiederholungen nach Strecke',
    'Progression': 'Steigerung', 'Fast finish': 'Schnelles Finale', 'Marathon-pace changes': 'Wechsel mit Marathontempo', 'Marathon-pace blocks': 'Marathontempo-Blöcke', 'Pickups': 'Tempoverschärfungen',
    'Tempo reps': 'Tempowiederholungen', 'Tempo and strides': 'Tempo und Steigerungen', 'Hill reps': 'Bergintervalle', 'Short hill reps': 'Kurze Bergintervalle',
    'Long hill reps': 'Lange Bergintervalle', 'Sprints': 'Sprints', 'Circuits': 'Bergrunden',
    'your race is short and fast': 'dein Rennen ist kurz und schnell', 'your race is a half marathon': 'dein Rennen ist ein Halbmarathon',
    'your race is a marathon': 'dein Rennen ist ein Marathon', 'your race is a trail run with climbs': 'dein Rennen ist ein Traillauf mit Anstiegen',
    'your longer races are strong for your #k pace, so speed is the limiter': 'deine längeren Rennen sind stark für dein #-km-Tempo, also ist die Geschwindigkeit der limitierende Faktor',
    'you slow more than usual over longer races, so endurance is the limiter': 'du wirst auf längeren Strecken stärker langsamer als üblich, also ist die Ausdauer der limitierende Faktor',
    'Quick and relaxed, not a sprint: every set as even as the first': 'Schnell und locker, kein Sprint: jede Serie so gleichmäßig wie die erste',
    'One minute on, one minute off: the same pace on every rep, from the first to the last': 'Eine Minute schnell, eine Minute locker: dasselbe Tempo bei jeder Wiederholung, von der ersten bis zur letzten',
    'Short and fast with short jogs: quick, light steps, the last rep as fast as the first': 'Kurz und schnell mit kurzen Trabpausen: schnelle, leichte Schritte, die letzte Wiederholung so schnell wie die erste',
    'Timed reps work on any flat loop: the last rep as strong as the first': 'Wiederholungen nach Zeit gehen auf jeder flachen Runde: die letzte so stark wie die erste',
    'Pace the long reps in the middle so the way down is as fast as the way up': 'Teile dir die langen Wiederholungen in der Mitte so ein, dass der Weg nach unten so schnell ist wie der nach oben',
    'Shorter reps, faster pace: start controlled, the last ones are the fastest': 'Kürzere Wiederholungen, schnelleres Tempo: kontrolliert beginnen, die letzten sind die schnellsten',
    'Long reps at #k to #k effort: even pace, relaxed shoulders': 'Lange Wiederholungen mit #-km- bis #-km-Einsatz: gleichmäßiges Tempo, lockere Schultern',
    'The long reps first, then the short ones a little faster, like a hard middle part and a fast finish': 'Erst die langen Wiederholungen, dann die kurzen etwas schneller, wie ein harter Mittelteil und ein schnelles Finale',
    'The floats are steady running, not a jog: they keep the effort going between the fast parts': 'Die Fließpausen sind gleichmäßiges Laufen, kein Traben: Sie halten die Belastung zwischen den schnellen Teilen aufrecht',
    'Threshold by distance: even splits on every rep, short jogs between': 'Schwelle nach Strecke: gleichmäßige Zwischenzeiten bei jeder Wiederholung, kurze Trabpausen dazwischen',
    'One steady block at threshold: settle into the pace in the first minutes, then hold it': 'Ein gleichmäßiger Block an der Schwelle: Finde in den ersten Minuten ins Tempo und halte es dann',
    'The short jogs keep it close to one long block: hold the pace, no rushed restarts': 'Die kurzen Trabpausen halten es nah an einem langen Block: Halte das Tempo, kein hastiger Neustart',
    'The faster parts build up fatigue; the steadier parts teach you to clear it while still running hard': 'Die schnelleren Teile bauen Ermüdung auf; in den ruhigeren lernst du, sie abzubauen, während du weiter hart läufst',
    'Threshold and marathon pace in turns: change pace smoothly, no surges': 'Schwelle und Marathontempo im Wechsel: Wechsle das Tempo fließend, ohne Antritte',
    'Start at marathon pace and finish at threshold: the last part is the hardest, so start controlled': 'Beginne im Marathontempo und ende an der Schwelle: Der letzte Teil ist der härteste, also starte kontrolliert',
    'Shorter blocks, a little faster each time: finish the last one strongest': 'Kürzere Blöcke, jedes Mal etwas schneller: Lauf den letzten am stärksten',
    'Threshold first, then a few fast minutes on tired legs, like the end of a race': 'Erst Schwelle, dann ein paar schnelle Minuten auf müden Beinen, wie am Ende eines Rennens',
    'Marathon pace and tempo in turns: smooth changes, relaxed breathing': 'Marathontempo und Tempo im Wechsel: fließende Wechsel, ruhige Atmung',
    'Start just under tempo and finish at the top of the range': 'Beginne knapp unter dem Tempo und ende am oberen Ende des Bereichs',
    'Short pickups in a steady run: back to tempo straight after each': 'Kurze Tempoverschärfungen in einem gleichmäßigen Lauf: danach sofort zurück ins Tempo',
    'Tempo in reps with short jogs: even pace on every rep': 'Tempo in Wiederholungen mit kurzen Trabpausen: gleichmäßiges Tempo bei jeder Wiederholung',
    'Tempo that finishes at threshold: the last minutes of each block are the hardest': 'Tempo, das an der Schwelle endet: Die letzten Minuten jedes Blocks sind die härtesten',
    'Strides after the tempo: quick and relaxed, not a sprint, with a full recovery between': 'Steigerungen nach dem Tempo: schnell und locker, kein Sprint, dazwischen volle Erholung',
    'A short, steep hill: drive the arms, quick steps, walk down if you need to': 'Ein kurzer, steiler Anstieg: kräftiger Armeinsatz, schnelle Schritte, bei Bedarf hinunter gehen',
    'A long, steady hill: strong and even, like a climb in a race': 'Ein langer, gleichmäßiger Anstieg: kräftig und gleichmäßig, wie ein Anstieg im Rennen',
    'Jog down easy': 'Locker hinuntertraben',
    'Sprints first while you are fresh: full effort but short, walk down for a full recovery': 'Zuerst die Sprints, solange du frisch bist: voller Einsatz, aber kurz, zur vollen Erholung hinunter gehen',
    'Then the reps on the same hill': 'Dann die Wiederholungen am selben Anstieg',
    'Hard up, steady over the top and round: strength and running on tired legs': 'Hart hinauf, gleichmäßig über die Kuppe und die Runde zurück: Kraft und Laufen auf müden Beinen',
    'Up and down the lengths of one hill: the same effort on every climb, the longest ones in the middle': 'Verschiedene Längen am selben Anstieg: derselbe Einsatz bei jedem Anstieg, die längsten in der Mitte',
  });
  // morning brief: distance reps and run pyramids in the title and the line
  const R = { '#×# m': '#×# m' };
  for (let n = 2; n <= 15; n++) { const x = `${Array(n).fill('#').join('-')} m`; R[x] = x; }
  const T = { 'at': 'bei', 'under': 'unter', 'over': 'über' }, UU = ['# W', '#–# W', '# bpm', '#–# bpm', '#:# /km', '#:#–#:# /km'];
  const KT = { 'VO2max': 'VO2max', 'Threshold': 'Schwelle', 'Tempo': 'Tempo', 'Hill': 'Berg' };
  for (const r of Object.keys(R)) { o[r] = R[r]; o[`${r} by feel`] = `${R[r]} nach Gefühl`; for (const [t, tv] of Object.entries(T)) for (const u of UU) o[`${r} ${t} ${u}`] = `${R[r]} ${tv} ${u}`;
    for (const [k, v] of Object.entries(KT)) o[`${k} ${r}`] = `${v} ${R[r]}`; }
  for (const k of Object.keys(o)) if (_DE_RAW[v2(k)] === undefined) _DE_RAW[v2(k)] = v2(o[k]);
  // the new names in every sentence that names a run session (same place among the numbers; sentences lower-case names)
  const VAR = [['VO#max repeats', 'VO#max-Wiederholungen', [['Short VO#max repeats', 'VO#max-Kurzintervalle'], ['Timed VO#max repeats', 'VO#max-Zeitintervalle'],
                 ['Run pyramid', 'Lauf-Pyramidenintervalle'], ['Descending VO#max repeats', 'VO#max-Stufenintervalle'], ['Long VO#max repeats', 'VO#max-Langintervalle'],
                 ['Mixed VO#max repeats', 'VO#max-Mischintervalle'], ['VO#max float reps', 'VO#max-Fließintervalle']]],
               ['Cruise intervals', 'Schwellenintervalle', [['Threshold repeats', 'Schwellenwiederholungen'], ['Continuous threshold run', 'Schwellen-Dauerblöcke'],
                 ['Broken threshold run', 'Schwellen-Langblöcke'], ['Run over-unders', 'Lauf-Over-Unders'], ['Threshold and marathon pace', 'Schwellen-Marathon-Wechselintervalle'],
                 ['Progression run to threshold', 'Steigerungsintervalle bis zur Schwelle'], ['Descending threshold run', 'Schwellen-Stufenblöcke'],
                 ['Threshold with a fast finish', 'Schwellenintervalle mit schnellem Finale']]],
               ['Tempo run', 'Tempolauf', [['Tempo with marathon-pace blocks', 'Tempolauf mit Marathontempo-Blöcken'], ['Progression tempo run', 'Tempo-Steigerungslauf'],
                 ['Tempo with pickups', 'Tempolauf mit Tempoverschärfungen'], ['Tempo repeats', 'Tempo-Intervalllauf'], ['Tempo with a threshold finish', 'Tempolauf mit Schwellenfinale'],
                 ['Tempo run and strides', 'Tempolauf mit Steigerungen'], ['Cut-down tempo run', 'Tempo-Stufenlauf']]],
               ['Hill repeats', 'Bergsprints', [['Short hill repeats', 'Steilhang-Sprints'], ['Long hill repeats', 'Berg-Langintervalle'], ['Hill sprints and repeats', 'Bergsprints und -intervalle'],
                 ['Hill circuits', 'Bergrunden'], ['Hill pyramid', 'Berg-Pyramidenintervalle']]]];
  const lc = t => /^VO/.test(t) ? t : t.charAt(0).toLowerCase() + t.slice(1);
  const hashes = t => (t.match(/#/g) || []).length, esc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), add = {};
  for (const [en, de, list] of VAR) for (const E1 of [...new Set([en, lc(en)])]) {
    const rx = new RegExp(`(^|[^A-Za-z-])${esc(E1)}(?![A-Za-z-])`), rd = new RegExp(`(^|[^A-Za-zÄÖÜäöüß-])${esc(de)}(?![A-Za-zÄÖÜäöüß-])`);
    for (const k of Object.keys(_DE_RAW)) {
      const v = _DE_RAW[k], mk = rx.exec(k), md = typeof v === 'string' ? rd.exec(v) : null;
      if (!mk || !md || hashes(k.slice(0, mk.index)) !== hashes(v.slice(0, md.index))) continue;
      for (const [e2, d2] of list) for (const e3 of E1 === en && mk.index > 0 ? [e2, lc(e2)] : E1 === en ? [e2] : [lc(e2)]) {
        const nk = k.slice(0, mk.index + mk[1].length) + e3 + k.slice(mk.index + mk[0].length);
        if (_DE_RAW[nk] === undefined && add[nk] === undefined) add[nk] = v.slice(0, md.index + md[1].length) + d2 + v.slice(md.index + md[0].length);
      }
    }
  }
  Object.assign(_DE_RAW, add);
})();
// B93: strength profile and model: exercise library, doses, load guidance, session texts, rowing, settings labels
(() => {
  const o = {
    '# × #': '# × #', '# × # s': '# × # s', '# × #–#': '# × #–#', '# × #–# per side': '# × #–# pro Seite', '#–#': '#–#', '#–# per side': '#–# pro Seite',
    'Rest # s': 'Pause # s', 'Rest # min': 'Pause # min', 'Rest # min # s': 'Pause # min # s',
    'Moderate weight: #–# reps in reserve (RPE #–#); add a little each week while the reps stay clean':
      'Mittleres Gewicht: #–# Wiederholungen in Reserve (RPE #–#); jede Woche etwas mehr, solange die Wiederholungen sauber bleiben',
    'Heavy: about # reps in reserve (RPE #); add weight when all sets feel easier': 'Schwer: etwa # Wiederholungen in Reserve (RPE #); mehr Gewicht, wenn sich alle Sätze leichter anfühlen',
    'Heavy but short: #–# reps in reserve (RPE #–#)': 'Schwer, aber kurz: #–# Wiederholungen in Reserve (RPE #–#)',
    'Light: about half your usual weight, # reps in reserve': 'Leicht: etwa die Hälfte deines üblichen Gewichts, # Wiederholungen in Reserve',
    'Controlled: #–# reps in reserve': 'Kontrolliert: #–# Wiederholungen in Reserve',
    'Slow # s lowering; stop #–# reps before your form breaks': 'Langsam in # s absenken; # bis # Wiederholungen vor dem Formverlust aufhören',
    'Stop a set before your form breaks': 'Beende den Satz, bevor die Technik nachlässt', 'Easy range, no pain': 'Lockerer Bewegungsumfang, kein Schmerz',
    'Full effort, full rest; stop when the height drops': 'Volle Kraft, volle Pause; aufhören, wenn die Höhe nachlässt', 'Easy': 'Locker',
    'Hold dumbbells or a kettlebell': 'Halte Kurzhanteln oder eine Kettlebell',
    'Strength: foundation': 'Kraft: Grundlage', 'Strength: heavy': 'Kraft: schwer', 'Strength: heavy and power': 'Kraft: schwer und Schnellkraft',
    'Strength deload': 'Kraft: Entlastung',
    'First weeks of a strength block: muscles, tendons and technique get ready for heavy loads': 'Erste Wochen eines Kraftblocks: Muskeln, Sehnen und Technik bereiten sich auf schwere Lasten vor',
    'Base phase: heavy, low-rep strength for climbs and sprints, without much extra muscle mass': 'Grundlagenphase: schwere Kraft mit wenigen Wiederholungen für Anstiege und Sprints, ohne viel zusätzliche Muskelmasse',
    'Build phase: one short heavy session holds the strength you built': 'Aufbauphase: eine kurze, schwere Einheit hält die aufgebaute Kraft',
    'Recovery week: lighter strength keeps the habit without adding fatigue': 'Erholungswoche: leichtere Kraft hält die Gewohnheit, ohne zu ermüden',
    'A stable trunk and hips keep your position steady when you get tired': 'Ein stabiler Rumpf und stabile Hüften halten deine Position, wenn du müde wirst',
    'Mobility keeps you loose without adding fatigue': 'Mobilität hält dich locker, ohne zu ermüden',
    'Foundation: moderate weights, more reps, learn the moves': 'Grundlage: mittlere Gewichte, mehr Wiederholungen, Bewegungen lernen',
    'Heavy, few reps, long rests: quality over quantity': 'Schwer, wenige Wiederholungen, lange Pausen: Qualität vor Menge',
    'Maintenance: two heavy sets, nothing to failure': 'Erhalt: zwei schwere Sätze, nichts bis zum Muskelversagen',
    'Deload: fewer sets, light weights': 'Entlastung: weniger Sätze, leichte Gewichte',
    'At the gym': 'Im Studio', 'At home': 'Zu Hause', 'After the run': 'Nach dem Lauf',
    'Slow and controlled; stop a set before your form breaks': 'Langsam und kontrolliert; brich einen Satz ab, bevor die Form bricht',
    'No gym day fits the strength session this week: a home version instead': 'Diese Woche passt kein Studiotag für die Krafteinheit: stattdessen eine Version für zu Hause',
    'Easy row': 'Lockeres Rudern', 'Rower intervals': 'Intervalle auf dem Rudergerät', 'No bike': 'Kein Rad',
    'Rower instead: # min easy, #–# strokes per minute, heart rate in your Z#': 'Stattdessen Rudergerät: # min locker, #–# Schläge pro Minute, Herzfrequenz in deiner Z#',
    'Rower instead: # min easy, # × # min hard (RPE #–#) with # min easy, # min easy': 'Stattdessen Rudergerät: # min locker, # × # min hart (RPE #–#) mit # min locker, # min locker',
    'About # TSS': 'Etwa # TSS',
    'gym any day': 'Studio an jedem Tag', 'gym on §': 'Studio am §', 'gym on ¦': 'Studio am ¦', '# pieces of equipment': '# Geräte', 'bodyweight only': 'nur Körpergewicht',
    '# a week': '# pro Woche',
    'Dumbbell or kettlebell': 'Kurzhantel oder Kettlebell', 'Dumbbell, kettlebell or a full bag': 'Kurzhantel, Kettlebell oder ein voller Rucksack',
    'Whole body': 'Ganzkörper', 'Grip and core': 'Griff und Core', 'Shoulders': 'Schultern', 'Calves and feet': 'Waden und Füße', 'Power': 'Schnellkraft',
    // settings labels
    'Home': 'Zu Hause', 'Gym': 'Studio', 'Home and gym': 'Zu Hause und im Studio', 'Mat': 'Matte', 'Resistance bands': 'Widerstandsbänder',
    'Mini bands': 'Minibänder', 'Dumbbells': 'Kurzhanteln', 'Kettlebells': 'Kettlebells', 'Barbell and rack': 'Langhantel und Ständer', 'Bench': 'Bank',
    'Pull-up bar': 'Klimmzugstange', 'Swiss ball': 'Gymnastikball', 'Suspension trainer (TRX)': 'Schlingentrainer (TRX)', 'Step or box': 'Stepper oder Box',
    'Foam roller': 'Faszienrolle', 'Rowing machine': 'Rudergerät', 'Bodyweight only': 'Nur Körpergewicht',
    'Core and stability': 'Core und Stabilität', 'Strength for power': 'Kraft für mehr Leistung', 'Injury resilience': 'Belastbarkeit', 'Bone health': 'Knochengesundheit',
    'New to weights': 'Neu im Krafttraining', 'Some experience': 'Etwas Erfahrung', 'Experienced': 'Erfahren',
    'Overhead': 'Über Kopf', 'Deep knee bend': 'Tiefe Kniebeuge', 'Floor work': 'Übungen am Boden', 'Jumping': 'Springen', 'Kneeling': 'Knien',
    'Heavy load on the spine': 'Schwere Last auf der Wirbelsäule', 'Weight on the wrists': 'Gewicht auf den Handgelenken', 'Adjustable': 'Verstellbar', 'Fixed weights': 'Feste Gewichte',
  };
  const strip = t => t.replace(/[.!?]$/, '');
  for (const e of Object.values(EXERCISES)) if (e.de) { o[e.name] = e.de[0]; o[e.focus] = o[e.focus] || e.de[1]; o[e.equip] = e.de[2]; o[strip(e.cue)] = strip(e.de[3]); }
  const n = t => t.replace(/\d+(?:\.\d+)?/g, '#');
  for (const k of Object.keys(o)) if (_DE_RAW[n(k)] === undefined) _DE_RAW[n(k)] = n(o[k]);
})();
// DE_TABLE>>
return (() => { const o = Object.create(null), mk = s => s.replace(/\{\S\d\}|[#§¶µ¦¤‡]/g, ch => ch.length > 1 ? ch : _DE_MK[ch]);
  for (const k of Object.keys(_DE_RAW)) o[mk(k)] = mk(_DE_RAW[k]); return o; })();
}
const _DE_MISS = new Set();

// B86: sentences with variable parts (who you are, the session name, a weekday): matched by pattern, the variable parts are
// translated on their own (names through the table, tokens through the marks), so no combination has to be listed.
const _DE_FEEL = { 'worse than usual': 'schlechter als sonst', 'normal': 'normal', 'good': 'gut', 'great': 'großartig', 'off': 'nicht gut' };
const _DE_TAGM = { 'have heavy legs': 'hast schwere Beine', 'are stressed': 'bist gestresst', 'slept badly': 'hast schlecht geschlafen', 'are sore': 'hast Muskelkater' };
const _DE_TAGS = { 'have heavy legs': 'schwere Beine hast', 'are stressed': 'gestresst bist', 'slept badly': 'schlecht geschlafen hast', 'are sore': 'Muskelkater hast' };
const _DE_FEELX = Object.keys(_DE_FEEL).join('|'), _DE_TAGX = '(?:' + Object.keys(_DE_TAGM).join('|') + ')(?: and (?:' + Object.keys(_DE_TAGM).join('|') + '))*';
const _DE_WHATX = `(?:${_DE_TAGX}|feel (?:${_DE_FEELX}))`;
// what you said / reported: main clause ("du hast schwere Beine und bist gestresst") or dependent clause ("dass du schwere Beine hast und …")
const _deFeel = (w, sub) => w.startsWith('feel ') ? (sub ? `dich ${_DE_FEEL[w.slice(5)]} fühlst` : `fühlst dich ${_DE_FEEL[w.slice(5)]}`)
  : w.split(' and ').map(t => (sub ? _DE_TAGS : _DE_TAGM)[t]).join(' und ');
const _DE_RULES = [
  [new RegExp(`^(?:You said you|you said you) (${_DE_WHATX})(?: (\\(HRV and sleep look normal, so likely fatigue or stress rather than illness\\)))?$`),
    (m) => `Du hast angegeben, dass du ${_deFeel(m[1], true)}` + (m[2] ? ' (HRV und Schlaf sehen normal aus, es ist also eher Müdigkeit oder Stress als eine Krankheit)' : '')],
  [new RegExp(`^[Yy]ou (${_DE_WHATX}) and your recovery markers are down$`), (m) => `Du ${_deFeel(m[1], false)}, und deine Erholungswerte sind niedrig`],
  [new RegExp(`^[Yy]ou feel (${_DE_FEELX}), but (?:your recovery markers are (low|reduced)|recovery signals are down)$`),
    (m) => `Du fühlst dich ${_DE_FEEL[m[1]]}, aber deine Erholungswerte sind ${m[2] === 'reduced' ? 'reduziert' : 'niedrig'}`],
  [/^Readiness looks (low|reduced), but the evidence is weak \((.+)\)$/, (m, tr) => `Die Bereitschaft wirkt ${m[1] === 'low' ? 'niedrig' : 'reduziert'}, aber die Datenlage ist dünn (${tr(2)})`],
  [/^(easy spin|easy jog) or rest instead of the planned (.+)$/, (m, tr) => `${m[1] === 'easy jog' ? 'locker joggen' : 'locker ausrollen'} oder Pause statt der geplanten Einheit (${tr(2, true)})`],
  [/^[Nn]o good day left for the (.+) on its own$/, (m, tr) => `Kein guter Tag mehr für die Einheit (${tr(1, true)}) allein`],
  [/^(.+), so we move the (.+) to (.+)$/, (m, tr) => `${tr(1)}, daher verschieben wir die Einheit (${tr(2, true)}) auf ${tr(3)}`],
];
function _deRules(body, vals, depth) {
  for (const [rx, fn] of _DE_RULES) {
    const rd = new RegExp(rx.source, 'd'), m = rd.exec(body);
    if (!m) continue;
    let bad = false;
    const tr = (i, name) => {
      const idx = m.indices[i], txt = m[i], off = _deMarks(body.slice(0, idx[0])), cnt = _deMarks(txt);
      const t = name ? txt.charAt(0).toUpperCase() + txt.slice(1) : txt;
      const r = _dePiece(t, vals.slice(off, off + cnt), depth + 1);
      if (r === null) { bad = true; return ''; }
      return r;
    };
    const out = fn(m, tr);
    if (!bad) return out;
  }
  return null;
}
// a clipped sentence ("… if your legs feel…"): find the full sentence in the table, translate it and clip the German at the same share of words
function _deTrunc(body, vals) {
  if (!/…$/.test(body)) return null;
  const stem = body.slice(0, -1), cap = stem.charAt(0).toUpperCase() + stem.slice(1);
  let best = null;
  for (const k of Object.keys(_deT())) if (k.length > cap.length && k.startsWith(cap) && (best === null || k.length < best.length)) best = k;
  if (best === null) return null;
  const g = _deFill(_deT()[best], vals).split(' '), n = stem.split(' ').length, e = best.split(' ').length;
  return g.slice(0, Math.max(1, Math.round(n / e * g.length))).join(' ').replace(/[,;:\s]+$/, '') + '…';
}
const _DE_RX = new RegExp('\\b[ABC]\\b(?= (?:race\\b|MTB race|gran fondo|gravel race|road race|run\\b|time trial|crit\\b|trail run\\b|triathlon\\b|duathlon\\b))|(\\d+) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December)\\b'
  + '|\\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:, (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun))*(?: and (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun))\\b|\\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:, (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun))*\\b'
  + '|\\d{1,3}(?:,\\d{3})+\\b|\\d+(?:\\.\\d+)?'
  + '|\\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\\b|\\b(January|February|March|April|June|July|August|September|October|November|December)\\b|\\bMay(?= \\d)'
  + '|\\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\\b', 'g');
function _deTok(s, names) {
  const vals = [], rx = names.length ? new RegExp(names.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + '|' + _DE_RX.source, 'g') : _DE_RX;
  const abbr = w => _DE_DN[_DN.indexOf(w)];
  const key = s.replace(rx, (m, d, mo, wl, ml, wa) => {
    if (names.includes(m)) { vals.push({ k: 5, v: m }); return '\uE005'; }
    if (/^[ABC]$/.test(m)) { vals.push({ k: 6, v: m }); return '\uE006'; }
    if (d !== undefined && mo !== undefined) { vals.push({ k: 0, v: d + '.' }, { k: 3, v: mo.length > 3 ? _DE_MNL[_MNL.indexOf(mo)] : _DE_MN[_MN.indexOf(mo)] }); return '\uE000 \uE003'; }
    if (/^[A-Z][a-z]{2}(,| and )/.test(m)) { vals.push({ k: 4, v: m.split(/, | and /).map(abbr).join(', ').replace(/, ([^,]*)$/, m.includes(' and ') ? ' und $1' : ', $1') }); return '\uE004'; }
    if (/^\d/.test(m)) { vals.push({ k: 0, v: m.indexOf(',') >= 0 ? m.replace(/,/g, '.') : m.replace('.', ',') }); return '\uE000'; }
    if (wl) { vals.push({ k: 2, v: _DE_DNL[_DNL.indexOf(wl)] }); return '\uE002'; }
    if (ml) { vals.push({ k: 3, v: _DE_MNL[_MNL.indexOf(ml)] }); return '\uE003'; }
    if (m === 'May') { vals.push({ k: 3, v: 'Mai' }); return '\uE003'; }
    if (wa) { vals.push({ k: 1, v: abbr(wa) }); return '\uE001'; }
    return m;
  });
  return { key, vals };
}
function _deFill(tpl, vals) {
  const by = [[], [], [], [], [], [], []]; vals.forEach(v => by[v.k].push(v.v));
  const n = [0, 0, 0, 0, 0, 0, 0];
  const pick = (k, i) => { const v = by[k][i]; return v === undefined ? '' : v; };
  return tpl.replace(/\{(\S)(\d)\}|[\uE000-\uE006]/g, (m, ch, i) => {
    if (ch) { const k = _DE_MARKS.indexOf(_DE_MK[ch]); return pick(k, +i - 1); }
    const k = m.charCodeAt(0) - 0xE000; return pick(k, n[k]++);
  });
}
// one piece (already tokenised) → German or null; vals are consumed in order of the marks
const _DE_SEPS = [null, '; ', ' · ', ': ', ', '];
function _deSplit(p, si) {
  const parts = [], seps = [];
  if (si === 0) { const rx = /([.!?]+) +/g; let last = 0, m; while ((m = rx.exec(p))) { parts.push(p.slice(last, m.index + m[1].length)); seps.push(' '); last = m.index + m[0].length; } parts.push(p.slice(last)); }
  else { const x = p.split(_DE_SEPS[si]); x.forEach((q, i) => { parts.push(q); if (i < x.length - 1) seps.push(_DE_SEPS[si]); }); }
  return { parts, seps };
}
function _deMarks(x) { let c = 0; for (let i = 0; i < x.length; i++) if (x.charCodeAt(i) >= 0xE000 && x.charCodeAt(i) <= 0xE006) c++; return c; }
function _dePiece(p, vals, depth) {
  const tail = /[.!?]+$/.exec(p), end = tail ? tail[0] : '', body = tail ? p.slice(0, -end.length) : p;
  if (!/[A-Za-z]{2}/.test(body)) return _deFill(p, vals);
  if (_deT()[body] !== undefined) return _deFill(_deT()[body], vals) + end;
  if (_deT()[p] !== undefined) return _deFill(_deT()[p], vals);
  if (depth > 0 && /^[a-z]/.test(body) && _deT()[body[0].toUpperCase() + body.slice(1)] !== undefined) return _deFill(_deT()[body[0].toUpperCase() + body.slice(1)], vals) + end;
  const rr = _deRules(body, vals, depth);
  if (rr !== null) return rr + end;
  const tt = _deTrunc(body, vals);
  if (tt !== null) return tt;
  if (depth > 3) return null;
  for (let si = 0; si < _DE_SEPS.length; si++) {
    const { parts, seps } = _deSplit(p, si);
    if (parts.length < 2) continue;
    const out = []; let cur = 0, ok = true;
    for (let i = 0; i < parts.length && ok; i++) {
      const c = _deMarks(parts[i]), tr = _dePiece(parts[i], vals.slice(cur, cur + c), depth + 1);
      cur += c;
      if (tr === null) ok = false; else { out.push(tr); if (i < seps.length) out.push(seps[i]); }
    }
    if (ok) return out.join('');
  }
  return null;
}
// (tests, tools) the smallest pieces of p that have no German text, split the way _dePiece splits
function _deDiag(p, vals, depth) {
  if (_dePiece(p, vals, depth) !== null) return [];
  for (let si = 0; si < _DE_SEPS.length; si++) {
    const { parts } = _deSplit(p, si);
    if (parts.length < 2) continue;
    const out = []; let cur = 0;
    for (const q of parts) { const c = _deMarks(q); out.push(..._deDiag(q, vals.slice(cur, cur + c), depth + 1)); cur += c; }
    return out;
  }
  return [p];
}
function _deStr(s, names) {
  if (!/[A-Za-z]{2}/.test(s)) return s;
  const { key, vals } = _deTok(s, names || []);
  // keep leading / trailing spaces and whole-string line breaks as they are
  const r = _dePiece(key, vals, 0);
  if (r !== null) return r;
  // partial: translate what can be translated sentence by sentence, record the rest
  for (const m of _deDiag(key, vals, 0)) _DE_MISS.add(m.replace(/[\uE000-\uE006]/g, ch => '#§¶µ¦¤‡'[ch.charCodeAt(0) - 0xE000]));
  return s;
}
// (tests, tools) the sentences of s that have no table entry of their own
function _deSentences(s, names) {
  const { key } = _deTok(s, names || []), out = [];
  for (const p of _deSplit(key, 0).parts) { const body = p.replace(/[.!?]+$/, ''); if (/[A-Za-z]{2}/.test(body) && _deT()[body] === undefined && _deT()[p] === undefined) out.push(body.replace(/[\uE000-\uE006]/g, ch => '#§¶µ¦¤‡'[ch.charCodeAt(0) - 0xE000])); }
  return out;
}
function _deify(v, names, k) {
  if (k !== undefined && _DE_SKIPTREE.has(k)) return v;
  if (typeof v === 'string') return k !== undefined && _DE_SKIP.has(k) ? v : _deStr(v, names);
  if (Array.isArray(v)) return v.map(x => _deify(x, names, k));
  if (v && typeof v === 'object') { const o = {}; for (const kk of Object.keys(v)) o[kk] = _deify(v[kk], names, kk); return o; }
  return v;
}
const _PLAIN_DE_RULES = [
  [/\b(f|F)itness \(CTL\)/g, '$1itness'], [/\b(F|f)orm \(TSB\)/g, (m, f) => f === 'F' ? 'Frische' : 'frische'],
  [/\bMüdigkeit \(ATL\)/g, 'Müdigkeit'], [/\bmüde \(ATL\)/g, 'müde'], [/\bIntensitätsfaktor\b/g, 'Intensität'],
  [/\bIF (\d)/g, 'Intensität $1'], [/\bIF ca\. /g, 'Intensität ca. '], [/\bIF\b/g, 'Intensität'],
  [/(\d) TSS\b/g, '$1 Lastpunkte'], [/\bTSS (\d)/g, 'Last $1'], [/\bTSS\b/g, 'Trainingslast'],
  [/\bCTL\b/g, 'Fitness'], [/\bATL\b/g, 'Müdigkeit'], [/\bTSB\b/g, 'Frische'], [/\bACWR\b/g, 'Lastanstieg'],
  [/\bNP (\d)/g, 'gewichtete Leistung $1'], [/\bVI (\d)/g, 'Variabilität $1'],
  [/^Form$/, 'Frische'], [/^Lastverhältnis$/, 'Lastanstieg'], [/\bForm ist tief\b/g, 'Frische ist sehr niedrig'],
  [/\bW′/g, 'anaerobe Reserve'], [/\bCP\b/g, 'kritische Leistung'],
];
function _plainDeStr(s) { return _PLAIN_DE_RULES.reduce((t, [re, to]) => t.replace(re, to), s); }
function _plainDeify(v) {
  if (typeof v === 'string') return _plainDeStr(v);
  if (Array.isArray(v)) return v.map(x => _plainDeify(x));
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = _plainDeify(v[k]); return o; }
  return v;
}
// language of one call: the option wins over c.lang; anything but 'de' is English
function _lang(c, opts) { const l = (opts && opts.lang) || (c && c.lang); return typeof l === 'string' && /^de/i.test(l) ? 'de' : 'en'; }
function _eventNames(c) { const s = new Set(); for (const e of (c && c._events) || []) if (e && e.name) s.add(String(e.name));
  for (const e of (c && c.events) || []) if (e && e.name) s.add(String(e.name)); return [...s].sort((a, b) => b.length - a.length); }
// the finished output in German; terms plain on top of it (the English plain pass is skipped for de)
function _deOut(c, out, terms) {
  const d = _deify(out, _eventNames(c));
  return terms === 'plain' ? _plainDeify(d) : d;
}

// ── Focus and Coach modules (B62–B64) ─────────────────────────────────────────
// One Coach tab for every athlete; the focus preset (setting 'focus', newest entry wins, default 'performance')
// decides which modules show and in what order, and what the three rings measure. Per-module overrides: setting
// 'modules' {modules: {id: true|false}}, newest entry wins as a whole (value null = back to the preset).
// model.layout = [{id, label, visible, preset}] in display order; the apps keep a registry id → view and fall back
// to their fixed layout when model.layout is missing (older engine). Unknown ids are ignored, new ids show by default.
//   performance: everything, the order the Coach tab had before B62 (race-focused amateur, data enthusiast)
//   fitness:     plain words by default, scores and week first, no load chart (time-crunched, fitness and weight)
//   health:      sleep, stress and energy first, training modules kept to today, week and rides
// model.rings = [{id, label, value, min, max, word, caption, level, sheet}]: ring 1 readiness; ring 2 week
// (health: sleep); ring 3 form (fitness: strain vs today's target; health: sleep score, 7-day average).
// A fuel ring for fitness needs a logged intake number, which the model does not have yet.
const FOCUS_PREFS = ['performance', 'fitness', 'health'];
const COACH_MODULES = [
  ['rings', 'Rings'], ['scores', 'Daily scores'], ['chatPrompt', 'Ask the coach'], ['today', 'Today'], ['week', 'This week'],
  ['insights', 'Insights'], ['season', 'Season and races'], ['raceDay', 'Race day'], ['loadChart', 'Load and fitness'],
  ['fuel', 'Fuelling'], ['ftp', 'FTP'], ['rides', 'Recent rides'], ['pastWeeks', 'Past weeks'], ['trends', 'Health trends'],
];
const _MOD_IDS = COACH_MODULES.map(m => m[0]);
const _FOCUS_PRESET = {
  performance: { order: _MOD_IDS, hidden: [] },
  fitness: { order: ['rings', 'scores', 'week', 'today', 'chatPrompt', 'insights', 'fuel', 'season', 'raceDay', 'rides', 'trends', 'ftp', 'pastWeeks', 'loadChart'],
             hidden: ['loadChart'] },
  health: { order: ['scores', 'rings', 'trends', 'chatPrompt', 'today', 'week', 'insights', 'rides', 'season', 'raceDay', 'fuel', 'ftp', 'pastWeeks', 'loadChart'],
            hidden: ['season', 'raceDay', 'fuel', 'ftp', 'pastWeeks', 'loadChart'] },
};
const FOCUS_INFO = {
  performance: { label: 'Performance', text: 'Races, power and the full training picture.' },
  fitness: { label: 'Fitness', text: 'Get fitter and keep the week on track, in plain words.' },
  health: { label: 'Health', text: 'Sleep, stress and energy first; training stays light.' },
};
// For Settings: the three choices with their one-line text and the modules each preset shows
function _focusOptions() {
  return FOCUS_PREFS.map(id => ({ id, label: FOCUS_INFO[id].label, text: FOCUS_INFO[id].text,
    modules: _layout(id, {}).filter(m => m.visible).map(m => m.label) }));
}
function _cleanModules(m) {
  const o = {};
  if (m && typeof m === 'object') for (const k of Object.keys(m)) if (_MOD_IDS.includes(k) && typeof m[k] === 'boolean') o[k] = m[k];
  return o;
}
function _layout(focus, overrides) {
  const P = _FOCUS_PRESET[focus] || _FOCUS_PRESET.performance, lbl = Object.fromEntries(COACH_MODULES);
  return P.order.map(id => {
    const preset = !P.hidden.includes(id);
    return { id, label: lbl[id], visible: id in (overrides || {}) ? overrides[id] : preset, preset };
  });
}
const _scLvl = v => v == null ? 'n' : v >= 70 ? 'g' : v >= 50 ? 'a' : 'r';
function _rings(c, focus, today, RS, glance, SC) {
  const R = RS || {}, has = R.score != null;
  const readiness = { id: 'readiness', label: 'Readiness', value: has ? R.score : null, min: 0, max: 100,
    word: has ? R.bandLabel || null : 'No data', caption: has ? (R.approx ? 'approximate' : null) : 'Needs about 3 weeks',
    level: has ? R.band || 'n' : 'n', sheet: 'readiness' };
  const W = glance.week;
  const week = { id: 'week', label: 'Week', value: W && W.target > 0 ? W.pct : null, planned: W && W.target > 0 ? W.plannedPct : null,
    min: 0, max: 100, word: W && W.target > 0 && W.plannedPct != null ? `Plan: ${W.plannedPct} %` : 'No target yet',
    caption: W && W.target > 0 ? `${W.done} of ${W.target} TSS` : null, level: 'n', sheet: 'week' };
  const F = glance.form;
  const form = { id: 'form', label: 'Form', value: F ? F.tsb : null, min: -30, max: 30, word: F ? F.label : 'No data',
    caption: F ? `fitness ${F.ctl}` : null, level: F ? ({ productive: 'g', neutral: 'n', fresh: 'g', detraining: 'a', overreaching: 'r' })[F.zone] || 'n' : 'n',
    zone: F ? F.zone : null, sheet: 'form' };
  if (focus === 'fitness') {
    const S = (SC && SC.strain) || {}, t = S.target;
    const strain = { id: 'strain', label: 'Strain', value: S.score != null ? S.score : null, min: 0, max: 100,
      word: S.score != null ? S.label : 'No data', caption: t ? `target ${t.low}–${t.high}` : null,
      target: t ? { low: t.low, high: t.high } : null,
      level: S.score == null || !t ? 'n' : S.score > t.high ? 'a' : S.score >= t.low ? 'g' : 'n', sheet: 'score:strain' };
    return [readiness, week, strain];
  }
  if (focus === 'health') {
    const S = (SC && SC.sleep) || {};
    const sleep = { id: 'sleep', label: 'Sleep', value: S.score != null ? S.score : null, min: 0, max: 100,
      word: S.score != null ? S.label : 'No data', caption: S.hours ? _fmtH(S.hours * 3600) : null, level: _scLvl(S.score), sheet: 'score:sleep' };
    const v = [];
    for (let i = 0; i < 7; i++) { const x = _sleepScore(c, _addDays(today, -i)); if (x.score != null) v.push(x.score); }
    const avg = v.length >= 3 ? Math.round(_mean(v)) : null;
    const trend = { id: 'healthTrend', label: 'Health trend', value: avg, min: 0, max: 100,
      word: avg != null ? _SC_LBL(avg, _SL_LABEL) : 'No data', caption: avg != null ? 'sleep, 7-day average' : 'Needs 3 nights',
      level: _scLvl(avg), sheet: 'trends' };
    return [readiness, sleep, trend];
  }
  return [readiness, week, form];
}

// ── Classification of a single activity ───────────────────────────────────────
function _classify(a, c) {
  if (a.kind === 'commute') return { type: 'Commute', key: false, zf: null };
  if (a.kind === 'strength') return { type: 'Core / strength', key: false, zf: null };
  let zf = null;
  if (a.z) { const t = a.z.reduce((x, y) => x + y, 0) || 1; zf = a.z.map(v => v / t); }
  if (a.if != null) {
    const H = 2.5 * 3600;
    const hi = zf ? zf[4] + zf[5] + zf[6] : 0, z4 = zf ? zf[3] : 0, mid = zf ? zf[2] + zf[3] : 0;
    const hiMin = zf ? (a.z[4] + a.z[5] + a.z[6]) / 60 : 0;
    const structured = a.trainer || (a.vi != null && a.vi <= 1.10);
    if (zf && !structured && a.if >= 0.70 && (hi >= 0.08 || (a.vi || 0) > 1.15)) {
      if (a.mt >= H && a.if < 0.80) return { type: 'Long ride', key: false, zf };
      return a.if >= 0.85 ? { type: 'Hard mixed ride', key: true, zf } : { type: 'Mixed ride', key: false, zf };
    }
    if (zf && hi >= 0.10 && hiMin >= 10 && a.mt < H) return { type: 'VO2max / intervals', key: true, zf };
    if (zf && mid + hi >= 0.40 && a.if >= 0.83 && a.mt < H) return { type: 'Threshold / sweet spot', key: true, zf };
    if (a.mt >= H && a.if < 0.82) return { type: 'Long ride', key: false, zf };
    if (a.if >= 0.83) return { type: 'Threshold / sweet spot', key: true, zf };
    if (a.if < 0.60) return { type: 'Recovery', key: false, zf };
    if (a.if < 0.76) return { type: 'Endurance', key: false, zf };
    return { type: 'Tempo', key: false, zf };
  }
  if (a.hr && c._hr && !/Run/.test(a.sport_type)) {
    // HR mode: IF from heart rate on the calibrated scale; avg HR separates hard from easy well,
    // but cannot tell VO2max from threshold work, so hard rides are just "hard".
    const i = _ifh(c, a.hr);
    if (a.mt >= 2.5 * 3600 && i < 0.82) return { type: 'Long ride', key: false, zf: null };
    if (i >= 0.83) return { type: 'Hard ride', key: true, zf: null };
    return { type: i < 0.60 ? 'Recovery' : i < 0.76 ? 'Endurance' : 'Tempo', key: false, zf: null };
  }
  if (a.hr) {
    const p = a.hr / c.max_hr, run = /Run/.test(a.sport_type);
    const base = p < 0.60 ? 'Recovery' : p < 0.70 ? 'Endurance' : p < 0.80 ? 'Tempo' : p < 0.90 ? 'Threshold' : 'Max effort';
    return { type: run ? (p < 0.70 ? 'Easy run' : base + ' run') : base, key: p >= 0.80, zf: null };
  }
  return { type: a.mt >= 2.5 * 3600 ? 'Long ride' : 'Unmeasured', key: false, zf: null };
}
// Time in low (Z1–Z2) / moderate (Z3) / high (Z4+): power stream where available,
// otherwise the whole session goes into the band of its average heart rate.
function _bands(a, c) {
  if (a.z) { const z = a.z; return [z[0] + z[1], z[2], z[3] + z[4] + z[5] + z[6]]; }
  if (a.hr && c._hr && !/Run/.test(a.sport_type)) {
    // HR mode: cut points fitted so that whole-session avg HR reproduces the power time-in-zone
    // shares of 122 rides with power + HR (57 / 16 / 27 % → 55 / 17 / 27 %); interval sessions
    // contain a lot of easy time, so their average sits lower than the classification cut (0.83).
    const i = _ifh(c, a.hr); return i < 0.84 ? [a.mt, 0, 0] : i < 0.88 ? [0, a.mt, 0] : [0, 0, a.mt];
  }
  if (a.hr) { const p = a.hr / c.max_hr; return p < 0.70 ? [a.mt, 0, 0] : p < 0.80 ? [0, a.mt, 0] : [0, 0, a.mt]; }
  return [a.mt, 0, 0];
}

// ── Time in zones (Fitness tab) ───────────────────────────────────────────────
// Seconds per zone over the last 7, 28 and 42 days (coach.json carries per-ride zones for about 6 weeks).
// Power: training rides with a power stream (a.z, Z1–Z7). Heart rate: whole-session average HR of training rides
// against threshold HR (the cut points of model.zones.hr), runs against the run threshold HR (RUN_HR_Z). Numbers only.
const ZT_DAYS = [7, 28, 42];
function _zoneTime(c, acts, today) {
  const L = _lthr(c), RL = c._rt && c._rt.lthr;
  const bikeCut = [0.81, 0.89, 0.95, 1.0], runCut = [0.85, 0.90, 0.95, 1.0];
  const bin = (hr, base, cuts) => { const p = hr / base; let i = 0; while (i < cuts.length && p >= cuts[i]) i++; return i; };
  const windows = ZT_DAYS.map(days => {
    const from = _addDays(today, -(days - 1));
    const w = acts.filter(a => a.kind === 'training' && a.date >= from && a.date <= today && a.mt > 0);
    const rides = w.filter(a => /Ride/.test(a.sport_type || '')), runs = w.filter(a => /Run/.test(a.sport_type || ''));
    const pz = rides.filter(a => Array.isArray(a.z) && a.z.length === 7);
    const power = [0, 0, 0, 0, 0, 0, 0]; pz.forEach(a => a.z.forEach((s, i) => power[i] += s || 0));
    const hrRides = L ? rides.filter(a => a.hr > 0) : [];
    const hr = [0, 0, 0, 0, 0]; hrRides.forEach(a => hr[bin(a.hr, L, bikeCut)] += a.mt);
    const hrRuns = RL ? runs.filter(a => a.hr > 0) : [];
    const runHr = [0, 0, 0, 0, 0]; hrRuns.forEach(a => runHr[bin(a.hr, RL, runCut)] += a.mt);
    return { days, from,
             power: pz.length ? power.map(Math.round) : null, powerRides: pz.length,
             hr: hrRides.length ? hr.map(Math.round) : null, hrRides: hrRides.length,
             runHr: hrRuns.length ? runHr.map(Math.round) : null, hrRuns: hrRuns.length };
  });
  return { windows };
}

// ── Readiness from Apple Health (HRV-guided training) ─────────────────────────
// Baseline = days d-67 … d-8: mean ± SD of ln(HRV); normal range = mean ± 0.5 SD
// (smallest worthwhile change, Plews / Kiviniemi). The 7-day rolling mean drives
// decisions; a single day only counts when far outside the range, because Apple's
// HRV is an average of a few spot readings. Resting HR and sleep add to it.
function _healthIndex(c) {
  if (!c._hIdx) c._hIdx = Object.fromEntries((c.health || []).map(h => [h.date, h]));
  return c._hIdx;
}
function _mean(a) { return a.reduce((x, y) => x + y, 0) / a.length; }
function _sd(a) { const m = _mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / Math.max(1, a.length - 1)); }
function _healthWindow(c, endIso, from, to, key) {     // values of days end-from … end-to
  const H = _healthIndex(c), out = [];
  for (let i = from; i >= to; i--) { const h = H[_addDays(endIso, -i)]; if (h && h[key] != null && h[key] > 0) out.push(h[key]); }
  return out;
}
function _hrvBaseline(c, day) {
  const b = _healthWindow(c, day, 67, 8, 'hrv').map(Math.log);
  return b.length >= 20 ? { mu: _mean(b), sd: _sd(b) } : null;
}
// Which HRV the readiness uses (B10). Overnight HRV (hrvn, the average while asleep) is far less noisy than
// Apple's daytime spot samples (hrv), so it wins whenever it has a baseline and enough readings this week.
// The two are never mixed: different scales, so each has its own baseline. Returns null without a baseline.
function _hrvSource(c, day) {
  const mk = (method, key) => {
    const b = _healthWindow(c, day, 67, 8, key).map(Math.log);
    return { method, key, nBase: b.length, n7: _healthWindow(c, day, 6, 0, key).length,
             base: b.length >= 20 ? { mu: _mean(b), sd: _sd(b) } : null };
  };
  const ov = mk('overnight', 'hrvn'), sp = mk('spot', 'hrv');
  if (ov.base && (ov.n7 >= 4 || !sp.base)) return ov;
  if (sp.base) return sp;
  return null;
}
// Stage shares of one night (deep + REM of the asleep time, awake share of the time in sleep), or null.
function _stageShares(h) {
  if (!h) return null;
  const asleep = (h.core || 0) + (h.deep || 0) + (h.rem || 0);
  if (!(h.deep > 0 || h.rem > 0) || asleep < 180) return null;
  return { dr: ((h.deep || 0) + (h.rem || 0)) / asleep, aw: (h.awake || 0) / (asleep + (h.awake || 0)) };
}
function _readiness(c, day) {
  const H = _healthIndex(c);
  const latest = H[day] || H[_addDays(day, -1)];
  const src = _hrvSource(c, day);
  const res = { hasData: false, level: 'n', label: 'No recent health data', items: [], hrvState: null,
                confidence: 'none', confidenceNote: '', strain: false, hrvMethod: null,
                summary: 'Readiness needs recent Apple Health data (HRV, resting heart rate, sleep).' };
  if (!latest) return res;
  if (!src || !src.base) {                       // new user or too few HRV days: say so, don't guess
    const have = Math.max(_healthWindow(c, day, 67, 0, 'hrv').length, _healthWindow(c, day, 67, 0, 'hrvn').length);
    res.confidence = 'low';
    res.confidenceNote = `only ${have} day${have === 1 ? '' : 's'} of HRV so far, about 20 are needed for your personal normal range`;
    res.summary = `Readiness is not available yet: ${res.confidenceNote}. It starts once there are about 3 weeks of Apple Health data.`;
    return res;
  }
  const base = src.base, overnight = src.method === 'overnight';
  res.hasData = true; res.hrvMethod = src.method;
  const items = [], why = [];
  const inp = res.inputs = { base, extras: {} };     // raw numbers for the 0-100 score (_readinessScore); not in the model output
  const hrv7 = _healthWindow(c, day, 6, 0, src.key);
  if (hrv7.length >= 4) {
    const m7 = _mean(hrv7.map(Math.log)), z7 = (m7 - base.mu) / base.sd;
    inp.z7 = z7;
    const lvl = z7 < -1 ? 'r' : z7 < -0.5 ? 'a' : 'g';
    res.hrvState = lvl;
    items.push({ key: 'hrv7', label: overnight ? 'Overnight HRV, 7-day average' : 'HRV, 7-day average', value: `${Math.round(Math.exp(m7))} ms`, level: lvl,
      detail: `your normal range is ${Math.round(Math.exp(base.mu - 0.5 * base.sd))}–${Math.round(Math.exp(base.mu + 0.5 * base.sd))} ms` });
  }
  const todayH = H[day];
  if (todayH && todayH[src.key] > 0) {
    const v = todayH[src.key], z = (Math.log(v) - base.mu) / base.sd;
    inp.z = z;
    items.push({ key: 'hrv', label: overnight ? 'Overnight HRV' : 'HRV today', value: `${Math.round(v)} ms`, level: z < -2 ? 'r' : z < -1 ? 'a' : 'g',
      detail: z < -2 ? 'far below normal' : z < -1 ? 'below normal' : z > 1 ? 'above normal' : 'normal' });
  }
  // Heart rate: the lowest overnight value when there is a baseline for it, otherwise Apple's resting HR
  const hmBase = _healthWindow(c, day, 67, 8, 'hrmin');
  if (hmBase.length >= 20 && todayH && todayH.hrmin > 0) {
    const rm = _mean(hmBase), d = todayH.hrmin - rm;
    const r3 = _healthWindow(c, day, 2, 0, 'hrmin'), d3 = r3.length ? _mean(r3) - rm : 0;
    inp.hr = { d, d3, rm };
    items.push({ key: 'rhr', label: 'Lowest overnight heart rate', value: `${Math.round(todayH.hrmin)} bpm`,
      level: d >= 5 ? 'r' : (d >= 3 || d3 >= 3) ? 'a' : 'g',
      detail: Math.round(d) === 0 ? `same as your ${Math.round(rm)} bpm baseline` : `${_sgn(d, 0)} vs your ${Math.round(rm)} bpm baseline` });
  } else {
    const rhrBase = _healthWindow(c, day, 67, 8, 'rhr');
    if (rhrBase.length >= 20 && latest.rhr > 0) {
      const rm = _mean(rhrBase), d = latest.rhr - rm;
      const r3 = _healthWindow(c, day, 2, 0, 'rhr'), d3 = r3.length ? _mean(r3) - rm : 0;
      inp.hr = { d, d3, rm };
      items.push({ key: 'rhr', label: 'Resting heart rate', value: `${Math.round(latest.rhr)} bpm`,
        level: d >= 5 ? 'r' : (d >= 3 || d3 >= 3) ? 'a' : 'g',
        detail: Math.round(d) === 0 ? `same as your ${Math.round(rm)} bpm baseline` : `${_sgn(d, 0)} vs your ${Math.round(rm)} bpm baseline` });
    }
  }
  if (todayH && todayH.sleep > 0) {                    // the night that ended today
    const sl = todayH.sleep, s7 = _healthWindow(c, day, 6, 0, 'sleep'), a7 = s7.length ? _mean(s7) : sl;
    inp.sleep = { h: sl, a7 };
    items.push({ key: 'sleep', label: 'Sleep last night', value: _slH(sl),
      level: sl < 5.5 ? 'r' : (sl < 6.5 || a7 < 6.5) ? 'a' : 'g', detail: `7-day average ${_slH(a7)}` });
  }
  const core = items.length;
  // Optional "body under strain" signals (B10), only when the night has them. Conservative: they never turn red,
  // one of them alone does not change the level (it is shown as a note), two or more count as one amber signal.
  const extra = [];
  if (todayH) {
    const rb = _healthWindow(c, day, 67, 8, 'resp');
    if (todayH.resp > 0 && rb.length >= 14) {
      const rm = _mean(rb), d = todayH.resp - rm;
      inp.extras.resp = { d, rm };
      extra.push({ key: 'resp', label: 'Breathing rate', value: `${todayH.resp.toFixed(1)} /min`, flag: d >= 1,
        detail: d >= 1 ? `${_sgn(d, 1)} vs your ${rm.toFixed(1)} /min baseline` : `usual (${rm.toFixed(1)} /min baseline)` });
    }
    const tb = _healthWindow(c, day, 30, 1, 'temp');
    if (todayH.temp > 0 && tb.length >= 5) {
      const d = todayH.temp - _median(tb);
      inp.extras.temp = { d };
      extra.push({ key: 'temp', label: 'Wrist temperature', value: `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)} °C`, flag: d >= 0.5,
        detail: d >= 0.5 ? 'warmer than your usual nights' : 'close to your usual nights' });
    }
    const sh = _stageShares(todayH);
    if (sh) {
      const hist = []; for (let i = 67; i >= 8; i--) { const x = _stageShares(H[_addDays(day, -i)]); if (x) hist.push(x); }
      if (hist.length >= 14) {
        const dm = _mean(hist.map(x => x.dr)), am = _mean(hist.map(x => x.aw));
        const lowDeep = sh.dr < dm - 0.08, wakeful = sh.aw > am + 0.05;
        inp.extras.sleepq = { ddr: dm - sh.dr, daw: sh.aw - am, dm, lowDeep, wakeful };
        extra.push({ key: 'sleepq', label: 'Sleep quality', value: `${Math.round(sh.dr * 100)}% deep + REM`, flag: lowDeep || wakeful,
          detail: lowDeep && wakeful ? 'less deep and REM sleep and more time awake than usual' : lowDeep ? `less deep and REM sleep than your usual ${Math.round(dm * 100)}%` : wakeful ? 'more time awake than usual' : `usual (${Math.round(dm * 100)}% deep + REM)` });
      }
    }
  }
  const coreAmbers = items.filter(i => i.level === 'a').length, reds = items.filter(i => i.level === 'r').length;
  const flags = extra.filter(e => e.flag);
  const counts = flags.length >= 2 || coreAmbers + reds > 0;
  for (const e of extra) {
    items.push({ key: e.key, label: e.label, value: e.value, detail: e.flag && !counts ? `${e.detail}; not enough on its own to change today's plan` : e.detail,
                 level: !e.flag ? 'g' : counts ? 'a' : 'n' });
  }
  res.strain = flags.length > 0;
  inp.counts = counts; inp.nFlags = flags.length;
  const ambers = coreAmbers + (flags.length >= 2 ? 1 : 0);
  res.level = reds || ambers >= 3 ? 'r' : ambers ? 'a' : 'g';
  res.label = { g: 'Ready to train', a: 'Take it a bit easier', r: 'Recovery first' }[res.level];
  res.items = items;

  // Confidence from what the data can support (B10): overnight or spot HRV, readings this week, baseline length,
  // spot noise, a missing latest night. Low confidence softens the plan's reaction (see planWeek).
  let conf = 2;
  const hit = (n, t) => { conf = Math.max(0, conf - n); why.push(t); };
  if (hrv7.length < 4) hit(2, `only ${hrv7.length} ${overnight ? 'overnight ' : ''}HRV reading${hrv7.length === 1 ? '' : 's'} this week`);
  else if (hrv7.length < 5) hit(1, `only ${hrv7.length} HRV readings this week`);
  if (!overnight) {
    conf = Math.min(conf, 1);
    why.push('daytime HRV spot samples only, which are noisy');
    if (base.sd > 0.3) hit(1, 'your HRV readings vary a lot from day to day');
  }
  if (src.nBase < 30) hit(1, `your normal range rests on only ${src.nBase} days`);
  if (!todayH || !(todayH[src.key] > 0)) hit(1, todayH ? 'no HRV reading for last night' : 'latest data is from yesterday');
  res.confidence = ['low', 'medium', 'high'][conf];
  res.confidenceNote = conf === 2 ? '' : why.join('; ');
  const issues = items.filter(i => i.level === 'a' || i.level === 'r').map(i => `${i.label} ${i.value} (${i.detail})`);
  const notes = items.filter(i => i.level === 'n').map(i => `${i.label} ${i.value} (${i.detail})`);
  res.summary = issues.length ? `${issues.join('; ')}.` : 'HRV, heart rate and sleep are all in your normal range.';
  if (notes.length) res.summary += ` Note: ${notes.join('; ')}.`;
  if (flags.length && counts) res.summary += ' Signs that your body is under strain.';
  if (!todayH && conf > 0) res.summary += ' Latest data is from yesterday.';
  if (conf === 0) res.summary = `Readiness is uncertain today: ${res.confidenceNote}. ${res.summary}`;
  return res;
}

// ── Readiness score 0-100 (UX PR 1) ───────────────────────────────────────────
// One number for the hero ring, built from the same signals as the level above. Each core signal gets a
// sub-score 0-100 on a piecewise-linear curve anchored at the level thresholds: 70 where the signal turns
// amber, 50 where it turns red, about 85-90 at your usual value. Then
//   weighted = 0.35 HRV 7-day + 0.20 HRV last night + 0.20 heart rate + 0.25 sleep   (renormalised over what exists)
//   raw      = min(0.6 x weighted + 0.4 x weakest, weakest + 20) - 5 per counted strain flag (max 10)
//              (weakest link: one signal pulls the score down, and a red signal alone can never read as green)
// Phase 1: the level stays the source of truth for the plan and the score is clamped into its band
// (g 70-100, a 50-69, r 0-49), so the number and the plan never disagree. `raw` keeps the unclamped value.
const _RS_W = { hrv7: 0.35, hrv: 0.20, rhr: 0.20, sleep: 0.25 };
const _RS_BAND = { g: [70, 100], a: [50, 69], r: [0, 49] };
const _RS_LABEL = { g: 'Ready', a: 'Ease off', r: 'Recover' };
const _RS_CURVE = {
  hrv7:  [[-2.25, 0], [-1, 50], [-0.5, 70], [0, 85], [0.5, 100]],      // z of the 7-day mean of ln HRV
  hrv:   [[-4.5, 0], [-2, 50], [-1, 70], [0, 85], [1, 100]],           // z of last night's ln HRV
  rhr:   [[-3, 100], [0, 85], [3, 70], [5, 50], [10, 0]],               // bpm above the baseline
  sleep: [[3.5, 0], [5.5, 50], [6.5, 70], [7.5, 90], [8, 100]],         // hours last night
  sleep7:[[5.5, 50], [6.5, 70], [7, 100]],                              // cap from the 7-day average (never below 50)
  resp:  [[-1, 100], [0, 90], [1, 70], [3, 40]],                        // breaths/min above the baseline
  temp:  [[-0.5, 100], [0, 90], [0.5, 70], [1.5, 40]],                  // °C above the 30-day median
  deep:  [[-0.08, 100], [0, 90], [0.08, 70], [0.2, 40]],                // deep + REM share below usual
  awake: [[-0.05, 100], [0, 90], [0.05, 70], [0.15, 40]],               // awake share above usual
};
function _rsCurve(x, pts) {                            // piecewise linear through pts, flat beyond both ends, 0-100
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    if (x <= x1) { const [x0, y0] = pts[i - 1]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); }
  }
  return pts[pts.length - 1][1];
}
// One plain action line per contributor and level (B92): what to do about it, not what it measures.
const _RS_ACT = {
  hrv7:  { g: 'Nothing to change.', a: 'Keep hard work light until your HRV is back in range.', r: 'Take it easy until your HRV is back in range.' },
  hrv:   { g: 'Nothing to change.', a: 'One night counts less than the week: watch the next days.', r: 'One night counts less than the week: watch the next days.' },
  rhr:   { g: 'Nothing to change.', a: 'Keep today easy and check again tomorrow.', r: 'Go easy or rest today.' },
  sleep: { g: 'Nothing to change.', a: 'Aim for an early night.', r: 'Protect tonight\'s sleep and keep today easy.' },
};
function _rsAction(k, lv) {
  if (lv === 'n') return 'No change to today\'s plan.';
  if (_RS_ACT[k]) return _RS_ACT[k][lv] || _RS_ACT[k].g;
  return lv === 'g' ? 'Nothing to change.' : 'Keep today easy.';
}
// R = _readiness(c, day). Returns { score, raw, band, bandLabel, approx, contributors[] } (score null without data).
function _readinessScore(c, day, R) {
  const out = { score: null, raw: null, band: 'n', bandLabel: null, approx: false, contributors: [] };
  if (!R || !R.hasData || !R.inputs) return out;
  const I = R.inputs, b = I.base, ms = x => Math.round(Math.exp(x));
  const sub = {}, extra = {};
  if (I.z7 != null) sub.hrv7 = _rsCurve(I.z7, _RS_CURVE.hrv7);
  if (I.z != null) sub.hrv = _rsCurve(I.z, _RS_CURVE.hrv);
  if (I.hr) sub.rhr = Math.min(_rsCurve(I.hr.d, _RS_CURVE.rhr), Math.max(50, _rsCurve(I.hr.d3, _RS_CURVE.rhr)));
  if (I.sleep) sub.sleep = Math.min(_rsCurve(I.sleep.h, _RS_CURVE.sleep), _rsCurve(I.sleep.a7, _RS_CURVE.sleep7));
  const E = I.extras || {};
  if (E.resp) extra.resp = _rsCurve(E.resp.d, _RS_CURVE.resp);
  if (E.temp) extra.temp = _rsCurve(E.temp.d, _RS_CURVE.temp);
  if (E.sleepq) extra.sleepq = Math.min(_rsCurve(E.sleepq.ddr, _RS_CURVE.deep), _rsCurve(E.sleepq.daw, _RS_CURVE.awake));
  const keys = Object.keys(_RS_W).filter(k => sub[k] != null);
  const wsum = keys.reduce((x, k) => x + _RS_W[k], 0);
  const penalty = I.counts ? Math.min(10, 5 * (I.nFlags || 0)) : 0;
  if (keys.length) {
    const weighted = keys.reduce((x, k) => x + _RS_W[k] * sub[k], 0) / wsum;
    const weakest = Math.min(...keys.map(k => sub[k]));
    const raw = Math.max(0, Math.min(100, Math.round(Math.min(0.6 * weighted + 0.4 * weakest, weakest + 20) - penalty)));
    const [lo, hi] = _RS_BAND[R.level] || [0, 100];
    out.raw = raw;
    out.score = Math.max(lo, Math.min(hi, raw));
    out.band = R.level;
  } else out.band = R.level;                           // a level without any core number: band word only
  out.bandLabel = _RS_LABEL[out.band] || null;
  out.action = { g: 'Train as planned.', a: 'Keep today easier than planned.', r: 'Take an easy day or rest.' }[out.band] || null;   // B92 hero line
  out.approx = R.confidence === 'low';

  // Contributors: what the detail sheet shows, in the order of the items. Short sentences (<= 90 characters).
  const ov = R.hrvMethod === 'overnight';
  for (const it of R.items) {
    const k = it.key;
    let detail = '', normal = null, score = null, weight = 0, pen = 0, nlo = null, nhi = null, unit = null;
    if (k === 'hrv7') {
      const lo = ms(b.mu - 0.5 * b.sd), hi = ms(b.mu + 0.5 * b.sd), z = I.z7;
      normal = `${lo}–${hi} ms`; nlo = lo; nhi = hi; unit = 'ms';
      detail = `${z < -1 ? 'Well below' : z < -0.5 ? 'Below' : z > 0.5 ? 'Above' : 'Within'} your normal ${lo}–${hi} ms this week.`;
    } else if (k === 'hrv') {
      const lo = ms(b.mu - b.sd), hi = ms(b.mu + b.sd), z = I.z;
      normal = `${lo}–${hi} ms`; nlo = lo; nhi = hi; unit = 'ms';
      const one = ov ? 'night' : 'reading';
      detail = z < -2 ? `Far below your usual ${lo}–${hi} ms. One ${one} counts less than the week.`
             : z < -1 ? `Below your usual ${lo}–${hi} ms. One ${one} counts less than the week.`
             : z > 1 ? `Above your usual ${lo}–${hi} ms for a single ${one}.`
             : `Normal for a single ${one} (${lo}–${hi} ms).`;
    } else if (k === 'rhr') {
      const { d, d3, rm } = I.hr, r = Math.round(rm), dd = Math.round(d);
      normal = `up to ${Math.round(rm + 2)} bpm`; nhi = Math.round(rm + 2); unit = 'bpm';
      detail = (dd === 0 ? `Same as your usual ${r} bpm` : `${_sgn(d, 0)} bpm vs your usual ${r} bpm`) +
               (d < 3 && d3 >= 3 ? ', but higher over the last 3 days.' : '.');
    } else if (k === 'sleep') {
      const { h, a7 } = I.sleep, s60 = _healthWindow(c, day, 67, 8, 'sleep');
      if (s60.length >= 14) { const m = _mean(s60), sd = _sd(s60); normal = `${_slH(m - 0.5 * sd)}–${_slH(m + 0.5 * sd)}`; nlo = m - 0.5 * sd; nhi = m + 0.5 * sd; }
      unit = 'h';
      detail = (h < 5.5 ? 'Very short night.' : h < 6.5 ? 'Short night.' : h < 7.5 ? 'A bit under 7 h 30.' : 'Enough sleep.') +
               (a7 < 6.5 ? ` Short all week: 7-day average ${_slH(a7)}.` : ` 7-day average ${_slH(a7)}.`);
    } else if (k === 'resp') {
      const { d, rm } = E.resp;
      normal = `up to ${(rm + 1).toFixed(1)} /min`; nhi = +(rm + 1).toFixed(1); unit = '/min';
      detail = d >= 1 ? `${_sgn(d, 1)} /min vs your usual ${rm.toFixed(1)} /min.` : `Usual for you (${rm.toFixed(1)} /min).`;
    } else if (k === 'temp') {
      normal = 'within +0.5 °C of usual';
      detail = E.temp.d >= 0.5 ? 'Warmer than your usual nights.' : 'Close to your usual nights.';
    } else if (k === 'sleepq') {
      const q = E.sleepq;
      normal = `${Math.round((q.dm - 0.08) * 100)}% deep + REM or more`;
      detail = q.lowDeep && q.wakeful ? 'Less deep and REM sleep, more time awake than usual.'
             : q.lowDeep ? `Less deep and REM sleep than your usual ${Math.round(q.dm * 100)}%.`
             : q.wakeful ? 'More time awake than usual.' : `Usual for you (${Math.round(q.dm * 100)}% deep + REM).`;
    }
    if (_RS_W[k] != null) { score = sub[k] != null ? Math.round(sub[k]) : null; weight = sub[k] != null ? +(_RS_W[k] / wsum).toFixed(2) : 0; }
    else {
      score = extra[k] != null ? Math.round(extra[k]) : null;
      if (it.level === 'a') pen = 5;                   // a counted strain flag (level 'n' = flagged, but alone)
      if (it.level === 'n') detail += ' Alone, no change to the plan.';
    }
    // B92 (additive, for the Health "Today" hero): numeric usual range (lo / hi, null = open end; hours for sleep), unit,
    // status good / amber / red / note, and one plain action line
    const lv = it.level;
    out.contributors.push({ key: k, label: it.label, value: it.value, detail, normal, level: lv, score, weight,
                            penalty: pen || undefined, lo: nlo != null ? +nlo.toFixed(k === 'sleep' ? 2 : 1) : null, hi: nhi != null ? +nhi.toFixed(k === 'sleep' ? 2 : 1) : null, unit,
                            status: { g: 'good', a: 'amber', r: 'red', n: 'note' }[lv] || 'good', action: _rsAction(k, lv) });
  }
  // the cap of 10 points: keep the penalty on the first two counted flags only
  let left = penalty;
  for (const ct of out.contributors) if (ct.penalty) { ct.penalty = Math.min(ct.penalty, left) || undefined; left -= ct.penalty || 0; }
  return out;
}
// The score for each of the last 14 days (oldest first), for the sparkline in the readiness sheet.
function _readinessHistory(c, today, Rtoday) {
  const out = [];
  for (let i = 13; i >= 0; i--) {
    const d = _addDays(today, -i), R = i === 0 && Rtoday ? Rtoday : _readiness(c, d), S = _readinessScore(c, d, R);
    out.push({ date: d, score: S.score, band: S.band, approx: S.approx || undefined });
  }
  return out;
}

// ── Daily scores: sleep, strain, stress, energy (B58) ─────────────────────────
// Four 0-100 numbers from Apple Health and the training log, each { score, label, confidence, drivers, text }.
// Every driver has a sub-score on a piecewise-linear curve (_rsCurve); the score is the weighted mean of the
// drivers that exist. Personal baselines come from the athlete's own history; with little history the
// confidence drops instead of guessing. score null = not enough data, text then says why.
// The readiness (above) does not use these: it stays the source of truth for the plan.
const _SC_LBL = (s, t) => s == null ? null : t.find(([lo]) => s >= lo)[1];
const _SC_EFF = s => s >= 80 ? 'positive' : s < 60 ? 'negative' : 'neutral';
// Effect labels (B58, fix B86). A driver "helps" only when it adds to the score and "weighs" only when it takes from it:
// - benefit drivers (duration, stages, interruptions, consistency, recovery): by sub-score, _SC_EFF.
// - cost drivers (sleep debt, stress signals) never help just because the number is small: sleep debt helps only
//   under 0.5 h, weighs above 2.5 h; the stress signals (a high sub-score = more stress) weigh from 60, help up to 30.
const _SC_EFF_DEBT = h => h < 0.5 ? 'positive' : h <= 2.5 ? 'neutral' : 'negative';
const _SC_EFF_STRESS = s => s >= 60 ? 'negative' : s <= 30 ? 'positive' : 'neutral';
const _SC_CONF = ['low', 'medium', 'high'];
const _SC_NONE = (text) => ({ score: null, label: null, confidence: 'none', drivers: [], text });
const _scDrv = (name, value, sub, text, key, eff) => ({ name, key, value, effect: eff || _SC_EFF(sub), text: _clip(text, 90), score: Math.round(sub) });
function _scWeighted(subs, W) {
  const ks = Object.keys(W).filter(k => subs[k] != null), w = ks.reduce((x, k) => x + W[k], 0);
  return ks.length ? ks.reduce((x, k) => x + W[k] * subs[k], 0) / w : null;
}
function _scDayTss(c, d) {                             // load of one day from the export's series (0 after its end)
  if (!c._scS) c._scS = Object.fromEntries((c.series || []).map(x => [x.date, x]));
  const x = c._scS[d];
  return x ? x.tss || 0 : 0;
}
const _hm = m => { m = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

// Sleep. Need = your median night over the last 30 (at least 7 h, at most 9 h; 7.5 h with < 7 nights),
// plus up to 45 min after a hard training day (TSS above 50). Drivers and weights:
//   duration 0.40 (hours vs need) · debt 0.20 (shortfall over 7 nights) · stages 0.15 (deep + REM share vs yours)
//   · interruptions 0.15 (awake minutes, wake-ups) · consistency 0.10 (bedtime / wake-time spread, 7 nights)
// A short night cannot be hidden by the rest: score <= duration sub-score + 25.
const _SL_W = { dur: 0.40, debt: 0.20, stages: 0.15, wake: 0.15, cons: 0.10 };
const _SL_CURVE = {
  dur:    [[0.6, 10], [0.75, 40], [0.9, 75], [1.0, 92], [1.05, 100]],     // hours / need
  debt:   [[0, 100], [2, 85], [4, 65], [7, 35], [10, 10]],                // hours short over 7 nights
  stages: [[-0.12, 30], [-0.06, 60], [0, 88], [0.04, 100]],               // deep + REM share minus your usual
  stAbs:  [[0.2, 40], [0.3, 65], [0.4, 88], [0.45, 100]],                 // the same without your own baseline yet
  awake:  [[10, 100], [30, 85], [60, 60], [120, 25]],                     // minutes awake in the night
  wakes:  [[2, 100], [5, 85], [10, 60], [20, 30]],                        // wake-ups
  cons:   [[15, 100], [30, 85], [60, 55], [120, 20]],                     // spread (SD) of bed and wake times, min
};
const _SL_LABEL = [[85, 'Great'], [70, 'Good'], [50, 'Fair'], [0, 'Poor']];
function _sleepNeed(c, day) {
  const hist = _healthWindow(c, day, 30, 1, 'sleep');
  const base = hist.length >= 7 ? Math.max(7, Math.min(9, _median(hist))) : 7.5;
  const tss = _scDayTss(c, _addDays(day, -1)), add = Math.max(0, Math.min(0.75, (tss - 50) / 200));
  return { base, add, need: base + add, n: hist.length, tss };
}
function _sleepScore(c, day) {
  const H = _healthIndex(c), h = H[day];
  if (!h || !(h.sleep > 0)) return _SC_NONE('No sleep recorded for last night.');
  const N = _sleepNeed(c, day), sub = {}, drv = [], raw = { hours: +h.sleep.toFixed(2), need: +N.need.toFixed(2) };
  const nights = _healthWindow(c, day, 30, 0, 'sleep').length;
  // duration
  sub.dur = _rsCurve(h.sleep / N.need, _SL_CURVE.dur);
  drv.push(_scDrv('Duration', `${h.sleep.toFixed(1)} h`, sub.dur,
    `${h.sleep.toFixed(1)} h of your ${N.need.toFixed(1)} h need` + (N.add > 0 ? ' (more after yesterday\'s training).' : '.'), 'dur'));
  // debt: shortfall vs the base need over the last 7 nights, a long night pays back at most 1 h
  const s7 = _healthWindow(c, day, 6, 0, 'sleep');
  if (s7.length >= 3) {
    const debt = Math.max(0, s7.reduce((x, s) => x + Math.max(-1, N.base - s), 0) * 7 / s7.length);
    sub.debt = _rsCurve(debt, _SL_CURVE.debt);
    raw.debt = +debt.toFixed(2);
    drv.push(_scDrv('Sleep debt', `${debt.toFixed(1)} h`, sub.debt,
      debt < 0.5 ? 'No sleep debt this week.' : `${debt.toFixed(1)} h short of your need over the last 7 nights.`, 'debt', _SC_EFF_DEBT(debt)));
  }
  // stages, only when the night has them
  const sh = _stageShares(h);
  let stagesOwn = false;
  if (sh) {
    const hist = []; for (let i = 30; i >= 1; i--) { const x = _stageShares(H[_addDays(day, -i)]); if (x) hist.push(x.dr); }
    stagesOwn = hist.length >= 7;
    const dm = stagesOwn ? _mean(hist) : null;
    sub.stages = stagesOwn ? _rsCurve(sh.dr - dm, _SL_CURVE.stages) : _rsCurve(sh.dr, _SL_CURVE.stAbs);
    raw.deepRem = Math.round(sh.dr * 100); if (stagesOwn) raw.usual = Math.round(dm * 100);
    drv.push(_scDrv('Deep + REM', `${Math.round(sh.dr * 100)}%`, sub.stages,
      stagesOwn ? `${Math.round(sh.dr * 100)}% deep + REM sleep, your usual is ${Math.round(dm * 100)}%.`
                : `${Math.round(sh.dr * 100)}% deep + REM sleep; your own usual needs a week of nights.`, 'stages'));
  }
  // interruptions
  const aw = h.awake != null ? h.awake : null, wk = h.wakes != null ? h.wakes : null;
  if (aw != null || wk != null) {
    sub.wake = Math.min(aw != null ? _rsCurve(aw, _SL_CURVE.awake) : 100, wk != null ? _rsCurve(wk, _SL_CURVE.wakes) : 100);
    const v = [aw != null ? `${Math.round(aw)} min awake` : null, wk != null ? `${wk} wake-up${wk === 1 ? '' : 's'}` : null].filter(Boolean).join(', ');
    if (aw != null) raw.awake = Math.round(aw); if (wk != null) raw.wakes = wk;
    drv.push(_scDrv('Interruptions', v, sub.wake, sub.wake >= 80 ? `${v}: a quiet night.` : `${v}: a restless night.`, 'wake'));
  }
  // consistency: spread of bed and wake times over the last 7 nights
  const on = [], wa = [];
  for (let i = 6; i >= 0; i--) { const x = H[_addDays(day, -i)]; if (x && x.onset != null && x.wake != null) { on.push(x.onset); wa.push(x.wake); } }
  if (on.length >= 4) {
    const spread = (_sd(on) + _sd(wa)) / 2;
    sub.cons = _rsCurve(spread, _SL_CURVE.cons);
    raw.spread = Math.round(spread);
    drv.push(_scDrv('Consistency', `±${Math.round(spread)} min`, sub.cons,
      spread <= 30 ? 'Regular bed and wake times this week.' : `Bed and wake times vary by about ${Math.round(spread)} min this week.`, 'cons'));
  }
  if (h.onset != null) raw.bed = Math.round(h.onset); if (h.wake != null) raw.wake = Math.round(h.wake);
  const w = _scWeighted(sub, _SL_W), score = Math.round(Math.max(0, Math.min(100, Math.min(w, sub.dur + 25))));
  let conf = 2; const why = [];
  if (!sh) { conf--; why.push('no sleep stages'); }
  if (nights <= 7) { conf = 0; why.push(`only ${nights} night${nights === 1 ? '' : 's'} of history`); }
  else if (N.n < 14) { conf--; why.push('under 2 weeks of history'); }
  const label = _SC_LBL(score, _SL_LABEL);
  const worst = drv.filter(d => d.effect === 'negative').sort((a, b) => a.score - b.score)[0];
  const text = worst ? `${label}: ${worst.text.charAt(0).toLowerCase()}${worst.text.slice(1)}` : `${label}: ${drv[0].text}`;
  return { score, label, confidence: _SC_CONF[conf], confidenceNote: why.length ? why.join('; ') : undefined, drivers: drv,
           text: _clip(text, 90), need: +N.need.toFixed(1), hours: h.sleep, raw };
}

// Strain: today's load on a log-like 0-100 scale, strain = 100 x ln(1 + L/30) / ln(1 + 400/30)
// (50 TSS ~ 37, 100 ~ 55, 200 ~ 76, 300 ~ 90). L = training TSS + untracked activity: steps above 1.25x
// your 30-day median count 2 TSS per 1000 (at most 40), so a busy day on foot shows, ordinary days do not.
// Target range: 70-125 % of today's planned TSS (the plan already reacts to readiness; a caller without the plan
// passes the readiness level: ease off x0.75, recover x0.5);
// a rest day (or no session) is the low band 0-20.
const _strainOf = L => Math.round(Math.max(0, Math.min(100, 100 * Math.log(1 + Math.max(0, L) / 30) / Math.log(1 + 400 / 30))));
const _ST_LABEL = [[80, 'Very high'], [60, 'High'], [35, 'Moderate'], [0, 'Light']];
function _strainScore(c, day, plan) {
  if (!c.series || !c.series.length) return _SC_NONE('Strain needs your training log.');
  const tss = _scDayTss(c, day), H = _healthIndex(c), h = H[day], drv = [];
  const stHist = _healthWindow(c, day, 30, 1, 'steps');
  let extra = 0, conf = 2;
  const raw = { tss: Math.round(tss) };
  drv.push({ name: 'Training', key: 'tss', value: `${Math.round(tss)} TSS`, effect: tss > 0 ? 'negative' : 'neutral',
             text: tss > 0 ? `Training load today: ${Math.round(tss)} TSS.` : 'No training recorded today.', score: _strainOf(tss) });
  if (h && h.steps > 0 && stHist.length >= 7) {
    const base = _median(stHist), over = h.steps - 1.25 * base;
    extra = Math.max(0, Math.min(40, over / 1000 * 2));
    raw.steps = Math.round(h.steps); raw.stepsUsual = Math.round(base);
    drv.push({ name: 'Untracked activity', key: 'steps', value: `${Math.round(h.steps).toLocaleString('en-US')} steps`, effect: extra > 0 ? 'negative' : 'neutral',
               text: extra > 0 ? `More on your feet than usual (about ${Math.round(base).toLocaleString('en-US')} steps a day).`
                               : `Steps close to your usual ${Math.round(base).toLocaleString('en-US')} a day.`, score: _strainOf(extra) });
  } else conf--;
  const score = _strainOf(tss + extra);
  let target = null;
  if (plan) {
    if (plan.rest || !(plan.tss > 0)) target = { low: 0, high: 20, why: 'rest day' };
    else {
      const f = { a: 0.75, r: 0.5 }[plan.level] || 1, t = plan.tss * f;
      target = { low: _strainOf(0.7 * t), high: _strainOf(1.25 * t), why: f < 1 ? 'planned session, eased for readiness' : 'planned session' };
    }
  }
  const label = _SC_LBL(score, _ST_LABEL);
  const text = !target ? `${label} strain today.`
    : score > target.high ? (target.why === 'rest day' ? 'Above the rest-day range: keep the rest of the day easy.' : 'Above today\'s target range.')
    : target.why === 'rest day' ? 'In the rest-day range.'
    : score >= target.low ? 'In today\'s target range.' : `Target for today: ${target.low}–${target.high}.`;
  raw.strain = score;
  return { score, label, confidence: _SC_CONF[conf], drivers: drv, text, target, load: Math.round(tss + extra), raw };
}

// Stress (daytime): HRV from Apple's daytime readings vs your 60-day baseline (z of ln HRV), and the daytime
// heart rate above your resting rate vs your usual gap (health key hrday, when the export has it).
// Mean of what exists; null without either. A training day raises both, so the text says so.
const _SR_CURVE = {
  hrv: [[-2, 85], [-1, 65], [-0.5, 50], [0, 35], [1, 15], [2, 5]],        // z of today's ln HRV
  hr:  [[-10, 10], [0, 35], [5, 55], [10, 75], [20, 95]],                 // bpm above your usual daytime gap
};
const _SR_LABEL = [[60, 'High'], [35, 'Medium'], [0, 'Low']];
function _stressScore(c, day) {
  const H = _healthIndex(c), h = H[day], sub = {}, drv = [], raw = {};
  let conf = 2;
  const hb = _healthWindow(c, day, 60, 1, 'hrv');
  if (h && h.hrv > 0 && hb.length >= 14) {
    const L = hb.map(Math.log), mu = _mean(L), sd = Math.max(0.05, _sd(L)), z = (Math.log(h.hrv) - mu) / sd;
    sub.hrv = _rsCurve(z, _SR_CURVE.hrv);
    raw.hrv = Math.round(h.hrv); raw.hrvUsual = Math.round(Math.exp(mu));
    drv.push({ name: 'Daytime HRV', key: 'hrv', value: `${Math.round(h.hrv)} ms`, effect: _SC_EFF_STRESS(sub.hrv), score: Math.round(sub.hrv),
               text: z < -1 ? `Below your usual ${Math.round(Math.exp(mu))} ms.` : z > 1 ? `Above your usual ${Math.round(Math.exp(mu))} ms.`
                            : `Close to your usual ${Math.round(Math.exp(mu))} ms.` });
    if (hb.length < 30) conf--;
  }
  if (h && h.hrday > 0) {
    const gaps = []; for (let i = 30; i >= 1; i--) { const x = H[_addDays(day, -i)]; if (x && x.hrday > 0 && x.rhr > 0) gaps.push(x.hrday - x.rhr); }
    const rest = h.rhr > 0 ? h.rhr : null;
    if (rest && gaps.length >= 7) {
      const g = _median(gaps), d = (h.hrday - rest) - g;
      sub.hr = _rsCurve(d, _SR_CURVE.hr);
      raw.hrday = Math.round(h.hrday); raw.hrUsual = Math.round(rest + g);
      drv.push({ name: 'Daytime heart rate', key: 'hr', value: `${Math.round(h.hrday)} bpm`, effect: _SC_EFF_STRESS(sub.hr), score: Math.round(sub.hr),
                 text: d >= 5 ? `${Math.round(d)} bpm higher above resting than usual.` : 'Usual for you, given your resting rate.' });
    }
  }
  const ks = Object.keys(sub);
  if (!ks.length) return _SC_NONE(h && (h.hrv > 0 || h.hrday > 0) ? 'Stress needs about 2 weeks of daytime HRV or heart rate.'
                                                                    : 'Stress needs daytime HRV or heart rate from Apple Health.');
  if (ks.length === 1) conf--;
  if (!sub.hr) conf = Math.min(conf, 1);            // spot HRV alone is noisy
  const score = Math.round(_mean(ks.map(k => sub[k]))), label = _SC_LBL(score, _SR_LABEL);
  const trained = _scDayTss(c, day) >= 40;
  const text = score >= 60 ? 'Your body shows signs of a demanding day.' : score >= 35 ? 'A fairly normal day for your body.' : 'Your body looks calm today.';
  return { score, label, confidence: _SC_CONF[conf], drivers: drv, raw,
           text: _clip(trained && score >= 35 ? `${text} Training adds to it.` : text, 90) };
}

// Energy bank for a moment of the day: starts at wake-up from recovery (mean of the readiness and sleep
// scores), drains 2.5 points per waking hour, by 0.35 x today's strain and by 0.25 per stress point above 35
// (stress scaled by the share of the day gone). Floor 0. A level, not a measurement.
const _EN_LABEL = [[70, 'High'], [40, 'Medium'], [20, 'Low'], [0, 'Very low']];
function _energyScore(c, day, now, RS, SL, ST, SR) {
  const parts = [RS && RS.score, SL && SL.score].filter(x => x != null);
  if (!parts.length) return _SC_NONE('Energy needs a readiness or sleep score for today.');
  const h = _healthIndex(c)[day], wakeMin = h && h.wake != null && h.wake > 180 && h.wake < 780 ? h.wake : 420;
  const t = now.getHours() * 60 + now.getMinutes(), awakeH = Math.max(0, t - wakeMin) / 60;
  const start = _mean(parts), dayShare = Math.min(1, awakeH / 16);
  const dIdle = 2.5 * awakeH, dStrain = ST && ST.score != null ? 0.35 * ST.score : 0;
  const dStress = SR && SR.score != null ? 0.25 * Math.max(0, SR.score - 35) * dayShare : 0;
  const score = Math.round(Math.max(0, Math.min(100, start - dIdle - dStrain - dStress)));
  const drv = [
    { name: 'Recovery', key: 'start', value: `${Math.round(start)}`, effect: _SC_EFF(start), score: Math.round(start),
      text: `Started the day at ${Math.round(start)} from readiness and sleep.` },
    { name: 'Day so far', key: 'idle', value: `−${Math.round(dIdle)}`, effect: 'neutral', score: Math.round(dIdle),
      text: `${awakeH.toFixed(1)} h awake since ${_hm(wakeMin)}.` },
  ];
  if (dStrain >= 1) drv.push({ name: 'Strain', key: 'dStrain', value: `−${Math.round(dStrain)}`, effect: 'negative', score: Math.round(dStrain), text: `Today's strain of ${ST.score} uses energy.` });
  if (dStress >= 1) drv.push({ name: 'Stress', key: 'dStress', value: `−${Math.round(dStress)}`, effect: 'negative', score: Math.round(dStress), text: 'A demanding day for your body uses energy too.' });
  const confs = [RS && RS.score != null ? RS.conf : null, SL && SL.score != null ? SL.confidence : null].filter(Boolean);
  const conf = Math.min(...confs.map(x => Math.max(0, _SC_CONF.indexOf(x))));
  const label = _SC_LBL(score, _EN_LABEL);
  const text = score >= 70 ? 'Plenty of energy left for today.' : score >= 40 ? 'Enough left; pace the rest of the day.'
             : score >= 20 ? 'Running low: keep the rest of the day easy.' : 'Little left: rest and sleep early.';
  return { score, label, confidence: _SC_CONF[conf], drivers: drv, text, at: _hm(t),
           raw: { start: Math.round(start), idle: Math.round(dIdle), dStrain: Math.round(dStrain), dStress: Math.round(dStress) } };
}
// All four for a day. plan = { tss, rest, level } of today (model passes the planned session), now = Date.
// hist = true adds `history` (last 30 days, B86) to each score and `explain` + `plot` to each driver.
function _scores(c, day, R, RSc, plan, now, hist) {
  const RS = RSc && RSc.score != null ? { score: RSc.score, conf: R && R.confidence } : null;
  const sleep = _sleepScore(c, day), strain = _strainScore(c, day, plan), stress = _stressScore(c, day);
  const energy = _energyScore(c, day, now, RS, sleep, strain, stress);
  const out = { sleep, strain, stress, energy };
  if (hist) _scHistory(c, day, out);
  for (const k in out) delete out[k].raw;
  return out;
}
// Drill-down (B86): the last 30 days of each score and of every driver's raw value, one row per day:
// { date, score, ...raw }. A day without data is { date, score: null } (a gap, never a zero). Past days come from the same
// per-day functions as today (readiness included, for the energy bank at 21:00), cached per day on c.
// Sleep rows: hours, need, debt (shortfall over the 7 nights up to that day), deepRem and usual (%), awake (min), wakes,
// bed and wake (minutes after midnight, bed can be negative), spread (min). Strain: tss, steps, stepsUsual, strain (+ tlow,
// thigh on today: past targets are not stored). Stress: hrv, hrvUsual, hrday, hrUsual. Energy: start, idle, dStrain, dStress.
const _SC_HIST_DAYS = 30;
// how a client plots a driver: keys = row fields, ref = row field of a reference line, band = row fields [low, high] of a
// shaded band (only the days that have them: today's strain target), fmt = h | min | pct | clock | tss | num | ms | bpm
const _SC_PLOT = {
  sleep: {
    dur: { keys: ['hours'], labels: ['Asleep'], ref: 'need', refLabel: 'Your need', fmt: 'h', kind: 'bar' },
    debt: { keys: ['debt'], labels: ['Sleep debt'], fmt: 'h', kind: 'line' },
    stages: { keys: ['deepRem'], labels: ['Deep + REM'], ref: 'usual', refLabel: 'Your usual', fmt: 'pct', kind: 'line' },
    wake: { keys: ['awake'], labels: ['Awake'], fmt: 'min', kind: 'bar' },
    cons: { keys: ['bed', 'wake'], labels: ['Bed', 'Wake'], fmt: 'clock', kind: 'line' } },
  strain: {
    tss: { keys: ['strain'], labels: ['Strain'], band: ['tlow', 'thigh'], bandLabel: 'Target range today', fmt: 'num', kind: 'bar' },
    steps: { keys: ['steps'], labels: ['Steps'], ref: 'stepsUsual', refLabel: 'Your usual', fmt: 'num', kind: 'bar' } },
  stress: {
    hrv: { keys: ['hrv'], labels: ['Daytime HRV'], ref: 'hrvUsual', refLabel: 'Your usual', fmt: 'ms', kind: 'line' },
    hr: { keys: ['hrday'], labels: ['Daytime heart rate'], ref: 'hrUsual', refLabel: 'Your usual', fmt: 'bpm', kind: 'line' } },
  energy: {
    start: { keys: ['start'], labels: ['Recovery'], fmt: 'num', kind: 'line' },
    idle: { keys: ['idle'], labels: ['Day so far'], fmt: 'num', kind: 'line' },
    dStrain: { keys: ['dStrain'], labels: ['Strain'], fmt: 'num', kind: 'bar' },
    dStress: { keys: ['dStress'], labels: ['Stress'], fmt: 'num', kind: 'bar' } },
};
function _scPastDay(c, d) {
  const cache = c._scHC || (c._scHC = {});
  if (cache[d]) return cache[d];
  const R = _readiness(c, d), RSc = _readinessScore(c, d, R);
  const RS = RSc && RSc.score != null ? { score: RSc.score, conf: R.confidence } : null;
  const sl = _sleepScore(c, d), sr = _stressScore(c, d);
  const st = c.series && c.series.length && c.series[0].date <= d ? _strainScore(c, d, null) : _SC_NONE('');
  return (cache[d] = { sleep: sl, strain: st, stress: sr, energy: _energyScore(c, d, new Date(`${d}T21:00:00`), RS, sl, st, sr) });
}
const _isNum = x => typeof x === 'number' && isFinite(x);
function _scExplain(k, key, rows) {
  const v = f => rows.map(r => r[f]).filter(_isNum), cnt = (f, fn) => rows.filter(r => _isNum(r[f]) && fn(r)).length;
  const avg = a => Math.round(_mean(a)), days = rows.length;
  const key2 = `${k}.${key}`;
  const n = f => v(f).length;
  switch (key2) {
    case 'sleep.dur': return n('hours') >= 3 ? `${cnt('hours', r => r.hours >= r.need)} of the last ${n('hours')} nights reached your need.` : null;
    case 'sleep.debt': return n('debt') >= 3 ? (Math.max(...v('debt')) >= 0.5 ? `Sleep debt peaked at ${Math.max(...v('debt')).toFixed(1)} h in the last ${days} days.` : `No sleep debt in the last ${days} days.`) : null;
    case 'sleep.stages': return n('deepRem') >= 3 ? `Deep + REM averaged ${avg(v('deepRem'))}% over the last ${n('deepRem')} nights.` : null;
    case 'sleep.wake': return n('awake') >= 3 ? `${cnt('awake', r => r.awake < 30)} of the last ${n('awake')} nights had under 30 min awake.` : null;
    case 'sleep.cons': return n('spread') >= 3 ? `Bed and wake times varied by about ${avg(v('spread'))} min over the last ${n('spread')} nights.` : null;
    case 'strain.tss': return n('tss') >= 3 ? `You trained on ${cnt('tss', r => r.tss > 0)} of the last ${n('tss')} days.` : null;
    case 'strain.steps': return n('steps') >= 3 ? `Steps were above your usual on ${cnt('steps', r => r.steps > 1.25 * r.stepsUsual)} of the last ${n('steps')} days.` : null;
    case 'stress.hrv': return n('hrv') >= 3 ? `Daytime HRV was below your usual on ${cnt('hrv', r => r.hrv < r.hrvUsual)} of the last ${n('hrv')} days.` : null;
    case 'stress.hr': return n('hrday') >= 3 ? `Daytime heart rate was above your usual on ${cnt('hrday', r => r.hrday > r.hrUsual)} of the last ${n('hrday')} days.` : null;
    case 'energy.start': return n('start') >= 3 ? `Recovery averaged ${avg(v('start'))} over the last ${n('start')} days.` : null;
    case 'energy.idle': return 'Each waking hour costs 2.5 points.';
    case 'energy.dStrain': return n('dStrain') >= 3 ? `Strain took ${avg(v('dStrain'))} points a day on average over the last ${n('dStrain')} days.` : null;
    case 'energy.dStress': return n('dStress') >= 3 ? `Stress took ${avg(v('dStress'))} points a day on average over the last ${n('dStress')} days.` : null;
  }
  return null;
}
function _scHistory(c, day, out) {
  const dates = []; for (let i = _SC_HIST_DAYS - 1; i >= 0; i--) dates.push(_addDays(day, -i));
  for (const k of ['sleep', 'strain', 'stress', 'energy']) {
    const rows = dates.map(d => {
      const S = d === day ? out[k] : _scPastDay(c, d)[k];
      return S && S.score != null ? { date: d, score: S.score, ...S.raw } : { date: d, score: null };
    });
    const t = out[k].target, last = rows[rows.length - 1];
    if (t && last.score != null) { last.tlow = t.low; last.thigh = t.high; }
    out[k].history = rows;
    for (const d of out[k].drivers) {
      const p = _SC_PLOT[k][d.key];
      if (!p) continue;
      d.plot = p;
      const e = _scExplain(k, d.key, rows);
      if (e) d.explain = e;
    }
  }
}
// today's planned session from planWeek's result, for the strain target
function _scPlan(P, day) {
  const p = (P.plan || []).find(x => x.date === day);
  if (!p) return null;
  const s = p.sess, rest = !s || s.code === 'REST' || s.base === 'REST' || !(s.tss > 0);
  return { tss: rest ? 0 : s.tss, rest, level: 'g' };   // planWeek has already eased today's session for readiness
}
// "now" for the energy bank: c.now (ISO time) when given; the clock when the day is today; else 21:00 of the day
function _scNow(c, day) {
  if (c.now) { const d = new Date(c.now); if (!isNaN(d)) return d; }
  const n = new Date();
  return _iso(n) === day ? n : new Date(`${day}T21:00:00`);
}

// ── Week share card (B25) ─────────────────────────────────────────────────────
// Numbers for the shareable weekly image. Training only (no commutes), nothing about health, sleep or place.
function _weekShare(w, c) {
  const run = a => /Run/.test(a.sport_type);
  const days = w.days.map(d => {
    const as = w.tr.filter(a => a.date === d);
    const b = [0, 0, 0]; as.forEach(a => _bands(a, c).forEach((v, i) => b[i] += v));
    const bt = b[0] + b[1] + b[2];
    const zone = !as.length ? 0 : bt && b[2] / bt >= 0.2 ? 3 : bt && (b[1] + b[2]) / bt >= 0.3 ? 2 : 1;
    const runMt = as.filter(run).reduce((x, a) => x + a.mt, 0), mt = as.reduce((x, a) => x + a.mt, 0);
    return { date: d, min: Math.round(mt / 60), sport: !as.length ? null : runMt * 2 > mt ? 'run' : 'bike', zone };
  });
  const top = w.tr.length ? w.tr.reduce((x, a) => (a.mt > x.mt ? a : x)) : null;
  return {
    rides: w.tr.filter(a => !run(a)).length, runs: w.tr.filter(run).length,
    hours: _fmtH(w.hTrain * 3600), km: Math.round(w.km), elev: Math.round(w.elev),
    days,
    longest: top ? { name: _clip(top.name || '', 40), dur: _fmtH(top.mt), km: top.dist ? +top.dist.toFixed(1) : null,
                     elev: top.elev ? Math.round(top.elev) : null, sport: run(top) ? 'run' : 'bike' } : null,
  };
}

// ── Weekly statistics + verdict ───────────────────────────────────────────────
function _weekStats(mon, acts, S, c) {
  const days = [...Array(7)].map((_, i) => _addDays(mon, i));
  const elapsed = days.filter(d => d <= S.today).length;
  const end = days[elapsed - 1];
  const wa = acts.filter(a => a.date >= mon && a.date <= days[6]);
  const tr = wa.filter(a => a.kind === 'training'), cm = wa.filter(a => a.kind === 'commute');
  const sum = (arr, f) => arr.reduce((x, a) => x + (f(a) || 0), 0);
  const bands = [0, 0, 0]; tr.forEach(a => _bands(a, c).forEach((v, i) => bands[i] += v));
  const bt = bands[0] + bands[1] + bands[2];
  const dl = days.slice(0, elapsed).map(d => (S.byDate[d] || { tss: 0 }).tss);
  const mean = dl.reduce((x, y) => x + y, 0) / dl.length;
  const sd = Math.sqrt(dl.reduce((x, y) => x + (y - mean) ** 2, 0) / dl.length);
  let a7 = 0, a28 = 0;
  for (let i = 0; i < 28; i++) { const t = (S.byDate[_addDays(end, -i)] || { tss: 0 }).tss; if (i < 7) a7 += t; a28 += t; }
  const trainDays = new Set(tr.filter(a => a.tss >= 20).map(a => a.date));
  const prev = S.byDate[_addDays(mon, -1)], fin = S.byDate[end];
  const efs = tr.filter(a => a.ef && !a.trainer).map(a => a.ef);
  const H = _healthIndex(c);
  const hd = days.slice(0, elapsed).map(d => H[d]).filter(Boolean);
  const hAvg = k => { const v = hd.map(h => h[k]).filter(x => x != null && x > 0); return v.length >= 3 ? _mean(v) : null; };
  const hrvLn = hd.map(h => h.hrv).filter(x => x > 0).map(Math.log);
  const hb = _hrvBaseline(c, end);
  return {
    hrvAvg: hAvg('hrv'), rhrAvg: hAvg('rhr'), sleepAvg: hAvg('sleep'),
    hrvZ: hb && hrvLn.length >= 3 ? (_mean(hrvLn) - hb.mu) / hb.sd : null,
    mon, days, elapsed, partial: elapsed < 7, wa, tr, cm, bands,
    hTrain: sum(tr, a => a.mt) / 3600, hCommute: sum(cm, a => a.mt) / 3600,
    km: sum(tr, a => a.dist), elev: sum(tr, a => a.elev),
    tss: sum(wa, a => a.tss), tssTrain: sum(tr, a => a.tss), tssCommute: sum(cm, a => a.tss),
    ctl: fin.ctl, atl: fin.atl, tsb: fin.ctl - fin.atl, dCtl: prev ? fin.ctl - prev.ctl : null,
    acwr: a28 > 0 ? a7 / (a28 / 4) : null,
    low: bt ? bands[0] / bt : null, mid: bt ? bands[1] / bt : null, high: bt ? bands[2] / bt : null,
    keys: tr.filter(a => _classify(a, c).key).length,
    core: wa.filter(a => a.kind === 'strength').length, coreTarget: c._coreTarget != null ? c._coreTarget : 2,
    longest: Math.max(0, ...tr.map(a => a.mt)),
    restDays: days.slice(0, elapsed).filter(d => !trainDays.has(d)).length,
    monotony: sd > 0 ? mean / sd : null,
    ef: efs.length ? _median(efs) : null, sessions: tr.length,
  };
}

function _weekVerdict(w) {
  const f = [];   // [level, badge, sentence]
  if (w.dCtl != null) {
    const b = `Fitness ${_sgn(w.dCtl)}`;
    if (w.dCtl > 7) f.push(['r', b, 'fitness ramp too steep (over +7 CTL/week): injury and illness risk']);
    else if (w.dCtl >= 2) f.push(['g', b, 'productive build']);
    else if (w.dCtl >= -2) f.push(['n', b, 'load held steady']);
    else f.push(['a', b, 'fitness dropping (fine if it was a planned recovery week)']);
  }
  if (w.acwr != null) {
    const b = `ACWR ${w.acwr.toFixed(2)}`;
    if (w.acwr > 1.5) f.push(['r', b, 'load spike against the last 4 weeks']);
    else if (w.acwr > 1.3) f.push(['a', b, 'load rising quickly against the last 4 weeks']);
    else if (w.acwr >= 0.8) f.push(['g', b, null]);
    else f.push(['a', b, 'load well below your recent level']);
  }
  if (w.low != null) {
    const b = w.mid > 0.25 ? 'Grey zone' : w.low < 0.70 ? 'Easy share low' : (w.high < 0.05 && w.sessions >= 3) ? 'No intensity' : 'Balanced mix';
    if (w.mid > 0.25) f.push(['r', b, `too much grey-zone riding (${_pct(w.mid)} in Z3)`]);
    else if (w.low < 0.70) f.push(['a', b, `easy share only ${_pct(w.low)} (aim for about 80%)`]);
    else if (w.high < 0.05 && w.sessions >= 3) f.push(['a', b, 'no high-intensity stimulus']);
    else f.push(['g', b, null]);
  }
  if (w.sleepAvg != null) {
    const b = `Sleep ${w.sleepAvg.toFixed(1)} h`;
    if (w.sleepAvg < 6.5) f.push(['a', b, `short sleep (${w.sleepAvg.toFixed(1)} h a night)`]);
    else f.push(['g', b, null]);
  }
  if (w.hrvZ != null) {
    const b = `HRV ${Math.round(w.hrvAvg)} ms`;
    if (w.hrvZ < -1) f.push(['r', b, 'HRV well below your normal range: recovery is lagging behind the load']);
    else if (w.hrvZ < -0.5) f.push(['a', b, 'HRV below your normal range']);
    else f.push(['g', b, null]);
  }
  if (!w.partial) {
    if (w.keys === 0) f.push(['a', '0 key', 'no quality session']);
    else if (w.keys > 3) f.push(['r', `${w.keys} key`, `${w.keys} hard sessions is too many to absorb`]);
    else f.push(['g', `${w.keys} key`, null]);
    if (w.longest >= 2 * 3600) f.push(['g', `Long ${_fmtH(w.longest)}`, null]);
    else f.push(['a', w.longest ? `Long ${_fmtH(w.longest)}` : 'No long', 'no long ride of 2 h or more']);
    if (w.coreTarget > 0) {
      if (w.core === 0) f.push(['a', 'No core', 'no core or strength session']);
      else f.push(['g', `${w.core} core`, null]);
    }
    if (w.restDays === 0) f.push(['r', '0 rest', 'no rest day']);
    else f.push(['g', `${w.restDays} rest`, null]);
    if (w.monotony != null) {
      if (w.monotony > 2) f.push(['r', `Monotony ${w.monotony.toFixed(1)}`, 'days too similar: vary hard and easy days']);
      else if (w.monotony > 1.5) f.push(['a', `Monotony ${w.monotony.toFixed(1)}`, 'little contrast between hard and easy days']);
      else f.push(['g', `Monotony ${w.monotony.toFixed(1)}`, null]);
    }
  }
  const pts = { g: 2, n: 1.5, a: 1, r: 0 };
  const score = f.length ? f.reduce((x, [l]) => x + pts[l], 0) / (2 * f.length) : null;
  const issues = f.filter(x => x[0] === 'r').concat(f.filter(x => x[0] === 'a')).map(x => x[2]).filter(Boolean);
  const good = f.filter(x => x[0] === 'g' && x[2]).map(x => x[2]);
  let text = issues.length ? issues.slice(0, 3).join('; ') : 'Well-balanced week';
  if (issues.length && good.length) text = good[0] + ', but ' + text;
  text = text.charAt(0).toUpperCase() + text.slice(1) + '.';
  const grade = w.partial ? 'in progress' : score >= 0.85 ? 'A' : score >= 0.7 ? 'B' : score >= 0.55 ? 'C' : 'D';
  return { flags: f, score, grade, text };
}

// ── Per-activity verdict ──────────────────────────────────────────────────────
function _actVerdict(a, cls, c, S, efNorm) {
  const out = [];   // [level, text]
  const f = c.ftp, min = s => Math.round(s / 60);
  if (a.kind === 'commute') return [['n', `Active commute, counted as light load (TSS ${Math.round(a.tss)}).`]];
  if (a.kind === 'strength') return [['g', `Core / strength session (${_fmtH(a.mt)}): counts toward your ${c._coreTarget != null ? c._coreTarget : 2} core sessions a week.`]];
  const t = cls.type, zf = cls.zf, z = a.z;
  const steady = STEADY_TYPES.includes(t);
  if (zf) {
    if (['Endurance', 'Long ride', 'Recovery'].includes(t)) {
      const mid = zf[2] + zf[3];
      if (mid > 0.30) out.push(['a', `Drifted into the grey zone: ${_pct(mid)} in Z3–Z4. Keep endurance rides under ${Math.round(f * 0.75)} W.`]);
      else out.push(['g', `Clean aerobic session: ${_pct(zf[0] + zf[1])} in Z1–Z2.`]);
    } else if (t === 'VO2max / intervals') {
      const m = min(z[4] + z[5] + z[6]);
      out.push(m >= 12 ? ['g', `${m} min in Z5+: a real VO2max stimulus.`]
                       : ['a', `Only ${m} min in Z5+; aim for 15–20 min per VO2max session.`]);
    } else if (t === 'Threshold / sweet spot') {
      const m = min(z[2] + z[3]), m4 = min(z[3]);
      out.push(m >= 30 ? ['g', `${m} min in Z3–Z4 (${m4} min at threshold) at IF ${a.if.toFixed(2)}: solid quality session.`]
                       : ['a', `Only ${m} min in Z3–Z4; 30–45 min of work is the usual target for this session type.`]);
    } else if (t === 'Hard mixed ride' || t === 'Mixed ride') {
      const hm = min(z[4] + z[5] + z[6]), m4 = min(z[3]);
      out.push(['a', `${hm} min in Z5+ and ${m4} min in Z4 from surges and climbs (VI ${(a.vi || 0).toFixed(2)}). ` +
        (t === 'Hard mixed ride' ? 'Counts as a hard day, but it does not replace structured intervals.'
                                 : 'Neither real Z2 nor structured intervals: decide which one the ride is meant to be.')]);
    }
    if (t === 'Tempo') out.push(['a', `Tempo ride (IF ${a.if.toFixed(2)}): this is the grey zone. Make it either truly easy or a structured interval session.`]);
  } else if (a.if != null) {
    out.push(['n', `${t} by intensity factor ${a.if.toFixed(2)} (no power stream for zone detail).`]);
  } else if (a.hr && c._hr) {
    out.push(['n', `${Math.round(a.hr / _lthr(c) * 100)}% of threshold HR on average; load from heart rate (TSS ${Math.round(a.tss)}).`]);
  } else if (a.hr) {
    out.push(['n', `${Math.round(a.hr / c.max_hr * 100)}% of max HR on average; load from heart rate (TSS ${Math.round(a.tss)}).`]);
  } else {
    out.push(['n', 'No power or heart rate: load estimated from duration.']);
  }
  if (a.vi && steady) {
    if (a.vi > 1.15) out.push(['a', `Uneven pacing (VI ${a.vi.toFixed(2)}): surges and coasting make a Z2 ride less effective.`]);
    else if (a.vi <= 1.05) out.push(['g', `Very even pacing (VI ${a.vi.toFixed(2)}).`]);
  }
  if (a.ef && steady) {
    const n = efNorm[a.trainer ? 'in' : 'out'];
    if (n) {
      const d = a.ef / n - 1;
      if (d >= 0.07) out.push(['g', `Efficiency factor ${a.ef.toFixed(2)}, ${_sgn(d * 100, 0)}% vs your 6-week ${a.trainer ? 'indoor' : 'outdoor'} steady-ride norm: aerobic fitness showing.`]);
      else if (d <= -0.07) out.push(['a', `Efficiency factor ${a.ef.toFixed(2)}, ${_sgn(d * 100, 0)}% vs your norm: fatigue, heat or HR drift?`]);
    }
  }
  if (a.np && !a.hr) out.push(['n', 'No heart rate recorded: efficiency checks unavailable.']);
  const ctl = (S.byDate[_addDays(a.date, -1)] || {}).ctl;
  if (ctl && a.tss > 2.5 * ctl) out.push(['n', `Big day: TSS ${Math.round(a.tss)} is ${(a.tss / ctl).toFixed(1)}× your daily fitness load. Plan an easy day after.`]);
  return out;
}

// ── Session library for the plan ──────────────────────────────────────────────
// ── Threshold estimate: confidence, breakthrough, test prompt (B09) ───────────────
// c.ftp_info comes from load_model.py ftp_info_at (older exports have none: nothing below applies):
//   {ftp, raw, source: auto|manual|none, confidence: high|medium|low|manual, last_hard, age_days, hard_84d,
//    decay_pct, breakthrough: {date, ftp, prior} | null}
// A manual FTP always wins and is never questioned. A low-confidence automatic FTP triggers a test
// (replacing the week's threshold session) unless a race, taper, recovery or illness is in the way.
const _CONF = { high: 'high', medium: 'medium', low: 'low', manual: 'set manually' };
function _ago(days) {
  if (days == null) return '';
  if (days < 14) return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  return days < 70 ? `${Math.round(days / 7)} weeks ago` : `${Math.round(days / 30.4)} months ago`;
}
function _ftpInfo(c, today) {
  const i = c.ftp_info;
  if (!i || !i.source || i.source === 'none' || !c.ftp) return null;
  const out = { ftp: Math.round(c.ftp), source: i.source, confidence: i.confidence || null,
                label: _CONF[i.confidence] || null, ageText: i.age_days != null ? _ago(i.age_days) : null, note: null, breakthrough: null, testSuggested: false, testReason: null };
  const age = i.age_days != null ? _ago(i.age_days) : null;
  if (i.source === 'manual') out.note = 'Set by you: always used as is, never changed automatically.';
  else if (i.confidence === 'high') out.note = `Reliable: ${i.hard_84d} hard efforts in the last 12 weeks, the latest ${age}.`;
  else if (i.confidence === 'medium') out.note = `Fairly reliable: the latest hard effort was ${age}${i.hard_84d > 1 ? '' : ', and it is the only one in 12 weeks'}.`;
  else out.note = `Uncertain: your last hard effort was ${age}${i.decay_pct > 0 ? `, so the estimate has been lowered by ${i.decay_pct}%` : ''}. A test would give a fresh number.`;
  // short variants for the first screen (UX 2): "FTP 211 W · medium confidence" + one fact
  out.short = i.source === 'manual' ? `FTP ${out.ftp} W · set by you` : `FTP ${out.ftp} W · ${out.label || 'unknown'} confidence`;
  out.shortNote = i.source === 'manual' ? 'used as is' : i.confidence === 'high' ? `${i.hard_84d} hard efforts in 12 weeks`
                : i.hard_84d > 0 ? `${i.hard_84d} hard effort${i.hard_84d === 1 ? '' : 's'} in 12 weeks` : `last hard effort ${age || 'a while ago'}`;
  const b = i.breakthrough;
  if (b && i.source === 'auto' && _span(b.date, today) <= 21)
    out.breakthrough = `New best effort on ${_fmtDay(b.date)}: FTP raised from ${Math.round(b.prior)} to ${Math.round(b.ftp)} W right away.`;
  return out;
}
// Is a test allowed this week? Never in race week, taper, peak or recovery phases, around any race
// (within 2 weeks, or this week), when ill, or in heart-rate mode (a test needs a power meter).
function _testBlock(c, mon, today, type, wp, ill) {
  if (c._hr) return 'heart-rate mode';
  if (type !== 'build' && type !== 'maintain') return type === 'taper' ? 'race week or taper' : type === 'recovery' ? 'recovery week' : 'peak week before a race';
  if (wp && wp.key !== 'build' && wp.key !== 'base') return 'a race is close';
  if (ill.some(x => x)) return 'you are unwell';
  const sun = _addDays(mon, 6), lim = _addDays(today, 14);
  if ((c._events || []).some(e => e.date >= mon && (e.date <= sun || (e.date <= lim && e.prio !== 'C')))) return 'a race is close';
  return null;
}

// ── Progression levels (B76) ──────────────────────────────────────────────────
// A ladder of workouts per energy system, ordered by difficulty and tagged with a level 1.0–10.0. Each step is
// { lv, reps, onS, offS (seconds), p, lo, hi (fractions of FTP), sub? }: `sub` splits every rep into n × (a s at aP,
// b s at bP) (30/15s, over-unders, bursts). LONG steps are a duration plus late efforts in the last hour.
// The athlete's level per family comes from history only (_progression); the plan picks the step at that level.
const _PS = (lv, reps, on, off, p, lo, hi, sub) => ({ lv, reps, onS: Math.round(on * 60), offS: Math.round(off * 60), p, lo, hi, ...(sub ? { sub } : {}) });
const _PV = (lv, reps, on, off) => _PS(lv, reps, on, off, 1.12, 1.06, 1.18);
const _PT = (lv, reps, on, off) => _PS(lv, reps, on, off, 0.98, 0.95, 1.02);
const _PSS = (lv, reps, on, off) => _PS(lv, reps, on, off, 0.91, 0.88, 0.94);
// B78 gravel family: 30/30 surges (the classic ladder), low-cadence torque (`cad` = rpm range), sweet spot with short
// sprints, tempo with surges, other surge sets (20/40, 40/20, 15/15) and sweet spot straight into 30/30s. The family rotates
// across these formats like VO2, THR and SST (B90; see Session formats: weekly rotation).
const _PG3 = (lv, reps, n) => _PS(lv, reps, n, 5, 1.20, 1.15, 1.25, { n, aS: 30, aP: 1.20, bS: 30, bP: 0.55, kind: '3030' });
// Session formats (variety): VO2, THR and SST rotate across formats, each with its own ladder on the same level scale
// (same levels as the classic ladder; work above the family's floor within ±20 % of the classic step, see
// tests/test_coach_variety.mjs). Seconds throughout; every rep plus its recovery is whole minutes. A mixed format
// has `blocks: [{reps, onS, offS, p, lo, hi, sub?}]` and `gapS` (easy time between blocks); its top-level reps / onS /
// offS / p / lo / hi are an aggregate for older readers. `bk` names the block shape: pyr (pyramid), set (30/30 set
// then longer reps), desc (descending threshold blocks with rising targets), vdesc (descending VO2max reps), tv (threshold
// block then VO2max reps), tprog (threshold blocks stepping up in thirds), tv2 (threshold reps then a VO2max finisher).
// Only the classic ladders are written out (PROG_FMT); every other format's ladder and all variants come from FMT_GRID.
const _PX = (lv, reps, onS, offS, p, lo, hi, sub, x) => ({ lv, reps, onS, offS, p, lo, hi, ...(sub ? { sub } : {}), ...(x || {}) });
const _offFit = (reps, on, want) => [want, want - 30, want + 30, want - 60, want + 60].find(o => reps * (on + o) % 60 === 0) || want;   // a whole-minute main set
const _V3030 = (lv, sets, n) => _PX(lv, sets, 60 * n, 180, 1.20, 1.15, 1.25, { n, aS: 30, aP: 1.20, bS: 30, bP: 0.55, kind: '3030' });
const _V4020 = (lv, sets, n) => _PX(lv, sets, 60 * n, 180, 1.17, 1.12, 1.22, { n, aS: 40, aP: 1.17, bS: 20, bP: 0.50, kind: '4020' });
// short reps just above threshold
const _TSUP = (lv, reps, on, off) => _PX(lv, reps, on * 60, off * 60, 1.02, 1.00, 1.05);
// a step made of blocks, with the aggregate on top
function _PB(lv, bk, blocks, gapS) {
  const reps = blocks.reduce((a, b) => a + b.reps, 0), on = blocks.reduce((a, b) => a + b.reps * b.onS, 0);
  const main = blocks.reduce((a, b) => a + b.reps * (b.onS + b.offS), 0) + (blocks.length - 1) * gapS;
  const wp = blocks.reduce((a, b) => a + b.reps * b.onS * b.p, 0) / on;
  const onS = Math.round(on / reps);
  return { lv, reps, onS, offS: Math.max(0, Math.round(main / reps) - onS), p: +wp.toFixed(3),
           lo: Math.min(...blocks.map(b => b.lo)), hi: Math.max(...blocks.map(b => b.hi)), blocks, gapS, bk };
}
const _VB = (m, off) => ({ reps: 1, onS: m * 60, offS: off * 60, p: 1.12, lo: 1.06, hi: 1.18 });
const _VPYR = (lv, mins) => _PB(lv, 'pyr', mins.map(m => _VB(m, m)), 0);
// the classic ladders; the other formats' ladders (slot 0) and all variants are generated below (PROG_VAR)
const PROG_FMT = {
  VO2: {
    long: [_PV(1, 4, 3, 3), _PV(2, 5, 3, 3), _PV(3, 4, 4, 4), _PV(4, 5, 4, 4), _PV(5, 4, 5, 4), _PV(6, 6, 4, 4), _PV(7, 5, 5, 4), _PV(8.5, 7, 4, 3), _PV(10, 6, 5, 4)],
  },
  THR: {
    long: [_PT(1, 3, 10, 3), _PT(2, 3, 12, 3), _PT(3, 2, 15, 5), _PT(4.5, 2, 20, 5), _PT(5.5, 3, 15, 5), _PT(7, 4, 12, 3), _PT(8, 2, 25, 6), _PT(10, 2, 30, 8)],
  },
  SST: {
    steady: [_PSS(1, 3, 10, 4), _PSS(2.5, 3, 12, 4), _PSS(4, 3, 15, 4), _PSS(5, 2, 20, 5), _PSS(6.5, 3, 20, 5), _PSS(8, 2, 30, 6), _PSS(10, 3, 25, 5)],
  },
  AN: {
    reps: [_PS(1, 8, 0.5, 3.5, 1.50, 1.40, 1.70), _PS(2, 10, 0.5, 3.5, 1.50, 1.40, 1.70), _PS(3, 8, 40 / 60, 200 / 60, 1.40, 1.30, 1.55),
           _PS(4, 10, 40 / 60, 200 / 60, 1.40, 1.30, 1.55), _PS(5, 6, 1, 4, 1.30, 1.22, 1.40), _PS(6, 8, 1, 4, 1.30, 1.22, 1.40),
           _PS(7, 5, 1.5, 4.5, 1.25, 1.18, 1.32), _PS(8.5, 6, 1.5, 4.5, 1.25, 1.18, 1.32), _PS(10, 6, 2, 5, 1.20, 1.13, 1.27)],
  },
  GRV: {
    '3030': [_PG3(1, 2, 6), _PG3(2, 2, 8), _PG3(3, 2, 10), _PG3(4.5, 3, 8), _PG3(6, 3, 10), _PG3(7, 4, 8), _PG3(8.5, 4, 10), _PG3(10, 4, 12)],
  },
};
Object.values(PROG_FMT).forEach(F => Object.entries(F).forEach(([id, L]) => L.forEach(s => { s.fmt = id; })));
const PROG_LADDER = {
  VO2: PROG_FMT.VO2.long, THR: PROG_FMT.THR.long, SST: PROG_FMT.SST.steady,
  AN: PROG_FMT.AN.reps, GRV: PROG_FMT.GRV['3030'],
  LONG: [[1, 120], [2, 150], [3, 180], [4, 180, 2, 10, 'tempo'], [5, 210, 2, 10, 'tempo'], [6, 210, 2, 15, 'sst'], [7, 240, 3, 10, 'sst'],
         [8, 240, 2, 20, 'sst'], [9, 270, 3, 15, 'sst'], [10, 300, 3, 20, 'sst']]
    .map(([lv, dur, reps, on, kind]) => ({ lv, dur, ...(reps ? { late: { reps, on, off: 5, kind, ...(kind === 'tempo' ? { p: 0.80, lo: 0.76, hi: 0.85 } : { p: 0.90, lo: 0.88, hi: 0.93 }) } } : {}) })),
};
const PROG_FAMS = ['VO2', 'THR', 'SST', 'AN', 'LONG', 'GRV'];
const PROG_NAME = { VO2: 'VO2max', THR: 'Threshold', SST: 'Sweet spot', AN: 'Anaerobic', LONG: 'Long ride', GRV: 'Gravel' };
// Without a progression (engine called outside the plan): the steps the plan used before B76.
const PROG_DEFAULT = { VO2: 4, THR: 4.5, SST: 2.5, AN: 1, LONG: 1, GRV: 2 };
const PROG_DAYS = 56;                                     // history window for the level
const _progLvTxt = v => (Math.round(v * 10) / 10).toFixed(1);
// "45 s" / "4 min" / "1.5 min"
const _secTxt = s => s < 60 ? `${s} s` : s % 60 ? `${+(s / 60).toFixed(1)} min` : `${s / 60} min`;
function _progIdx(fam, level, maxDur, ladder) {
  const L = ladder || PROG_LADDER[fam];
  let i = 0;
  L.forEach((s, j) => { if (s.lv <= level + 1e-9 && (maxDur == null || s.dur == null || s.dur <= maxDur)) i = j; });
  return i;
}
// Short label of a step: "5 × 4 min", "3 × 10 × 30/15 s", "3 × (4 × 2/1 min) over-unders", "3 h 30 + 2 × 15 min sweet spot"
function _progLabel(fam, s) {
  if (fam === 'LONG') return _fmtH(s.dur * 60) + (s.late ? ` + ${s.late.reps} × ${s.late.on} min ${s.late.kind === 'tempo' ? 'tempo' : 'sweet spot'}` : ' Z2');
  const u = s.sub;
  if (s.blocks) {
    const B = s.blocks, mins = B.map(b => b.onS / 60).join('-');
    if (s.bk === 'tprog') return `${B.length / 3} × ${_secTxt(3 * B[0].onS)} progressive`;
    if (s.bk === 'sfin') return `${B.length / 2} × (${_secTxt(B[0].onS)} + ${B[1].sub.n} × 30/30 s)`;
    if (s.bk === 'apyr') { const x = _round(B);
      return `${B.length > x.length ? `${B.length / x.length} × ` : ''}${x.map(b => b.onS).join('-')} s pyramid`; }
    if (s.bk === 'adesc') { const m = B.findIndex((b, j) => j > 0 && b.onS > B[j - 1].onS), x = B.slice(0, m > 0 ? m : B.length);
      return `${B.length > x.length ? `${B.length / x.length} × ` : ''}${x.map(b => b.onS).join('-')} s`; }
    if (s.bk === 'tv' || s.bk === 'tv2') return `${B[0].reps > 1 ? B[0].reps + ' × ' : ''}${_secTxt(B[0].onS)} + ${B[1].reps} × ${_secTxt(B[1].onS)}`;
    return s.bk === 'pyr' ? `${mins} min pyramid` : s.bk === 'desc' || s.bk === 'vdesc' ? `${mins} min` : `${B[0].sub.n} × 30/30 s + ${B[1].reps} × ${_secTxt(B[1].onS)}`;
  }
  if (!u) return `${s.reps} × ${_secTxt(s.onS)}${s.cad ? ` at ${s.cad[0]}–${s.cad[1]} rpm` : ''}`;
  if (u.kind === '3030') return `${s.reps} × ${u.n} × 30/30 s`;
  if (u.kind === '4020') return `${s.reps} × ${u.n} × 40/20 s`;
  if (u.kind === '6060') return `${s.reps} × ${u.n} × 60/60 s`;
  if (u.kind === 'gss' || u.kind === 'ans') return `${s.reps} × ${u.n} × ${u.aS}/${u.bS} s`;
  if (u.kind === 'ahold') return `${s.reps} × ${_secTxt(s.onS)}: ${u.aS} s attack, then hold`;
  if (u.kind === 'kick') return `${s.reps} × ${_secTxt(s.onS)} with a kick`;
  if (u.kind === 'cc') return `${s.reps} × ${_secTxt(s.onS)} criss-cross`;
  if (u.kind === 'sstu') return `${s.reps} × ${_secTxt(s.onS)} tempo / sweet spot`;
  if (u.kind === 'ttt' || u.kind === 'sstt') return `${s.reps} × ${_secTxt(s.onS)} with a threshold finish`;
  if (u.kind === 'hs') return `${s.reps} × ${_secTxt(s.onS)} hard starts`;
  if (u.kind === 'surge') return `${s.reps} × ${_secTxt(s.onS)} with surges`;
  if (u.kind === 'prog') return `${s.reps} × ${_secTxt(s.onS)} progressive`;
  if (u.kind === 'sprint') return `${s.reps} × ${_secTxt(s.onS)} with sprints every ${_secTxt(u.aS + u.bS)}`;
  if (u.kind === 'tsurge') return `${s.reps} × ${_secTxt(s.onS)} tempo with surges every ${_secTxt(u.aS + u.bS)}`;
  if (u.kind === '3015') return `${s.reps} × ${u.n} × 30/15 s`;
  if (u.kind === 'ou') return `${s.reps} × (${u.n} × ${u.aS / 60}/${u.bS / 60} min) over-unders`;
  return `${s.reps} × ${_secTxt(s.onS)} with bursts`;
}
// Work minutes of a step (for mapping a past ride to the nearest step)
const _progWork = s => s.dur != null ? s.dur : s.reps * s.onS / 60;
function _progMap(fam, work) {
  if (work == null || !(work > 0)) return null;
  const L = PROG_LADDER[fam];
  if (fam === 'LONG') { let i = 0; L.forEach((s, j) => { if (!s.late && s.dur <= work + 10) i = j; }); return L[i].lv; }
  let best = L[0];
  for (const s of L) if (Math.abs(_progWork(s) - work) < Math.abs(_progWork(best) - work)) best = s;
  return best.lv;
}
// Family and work minutes of a past ride without a compliance record (zones a.z in seconds, Z1…Z7)
function _progFamOf(a, c) {
  if (a.kind !== 'training') return null;
  const k = _classify(a, c), z = a.z;
  if (k.type === 'Long ride' || (!k.key && _isBike(a) && a.mt >= 150 * 60)) return { fam: 'LONG', work: a.mt / 60 };
  if (k.type === 'VO2max / intervals') {
    const an = z ? (z[5] + z[6]) / 60 : 0, v = z ? (z[4] + z[5]) / 60 : null;
    if (z && an >= 3 && z[5] + z[6] >= 0.8 * z[4]) return { fam: 'AN', work: an };
    return { fam: 'VO2', work: v };
  }
  if (k.type === 'Threshold / sweet spot') {
    if (z && z[2] > z[3]) return { fam: 'SST', work: 0.8 * (z[2] + z[3]) / 60 };
    return { fam: 'THR', work: z ? z[3] / 60 : null };
  }
  if (k.type === 'Hard ride') return { fam: 'THR', work: null };
  return null;
}
// One step of progress for a session ridden as planned: +1.0 up to level 3, +0.5 from level 8.
const _progInc = L => L <= 3 ? 1 : L >= 8 ? 0.5 : +(1 - (L - 3) * 0.1).toFixed(2);
// Conservative starting level from fitness (CTL) when there is no history for a family
const _progDefault = ctl => ctl < 25 ? 1 : ctl < 40 ? 2 : ctl < 55 ? 3 : ctl < 70 ? 4 : 5;
// The level per family on `today`, from the last PROG_DAYS days (only data before today). Per session of the family:
//   completed and rated right (or not rated) → +_progInc; rated easy (1–2) → +1.0; rated very hard (4) or partly
//   done → hold; failed (rated 5, no work found) or missed → −0.5. A session more than a level below yours does not raise it.
// Rides without a compliance score or a rating count half a step. The first session of a family sets the starting
// level: the median of its rides mapped to the nearest ladder step (by work minutes), at most the CTL default + 2. Weeks without the
// family cost −0.25 (recovery weeks, easy weeks and weeks with illness or a break hold); after 3+ days of illness −1.
// An amber day keeps the step: the readiness rule cuts its main set by a third instead.
function _progression(c, S, acts, today) {
  if (c._progPin) {                                       // tests only: fixed levels (true = the pre-B76 steps)
    const pin = { ...PROG_DEFAULT, ...(c._progPin === true ? {} : c._progPin) };
    return Object.fromEntries(PROG_FAMS.map(f => { const st = PROG_LADDER[f][_progIdx(f, pin[f])];
      return [f, { level: pin[f], trend: 'steady', source: 'pinned', sessions: 0, next: { level: st.lv, name: _progLabel(f, st) } }]; }));
  }
  const FB = _feedback(c), from = _addDays(today, -PROG_DAYS);
  const st0 = S.byDate[_addDays(from, -1)] || S.s[0] || { ctl: 0 };
  const def = _progDefault(st0.ctl);
  const P = {}, ago = _addDays(today, -28);
  PROG_FAMS.forEach(f => { P[f] = { level: def, seeded: false, n: 0, weeks: new Set(), ago: null }; });
  const comp = {}, ev = [];
  (c._compHist || []).forEach(r => { if (r.id != null && !r.swap) comp[r.id] = r; });
  (c._compHist || []).filter(r => r.id == null && r.key && r.status === 'missed' && r.plannedDate >= from && r.plannedDate < today)
    .forEach(r => { if (P[r.code]) ev.push({ date: r.plannedDate, fam: r.code, missed: true }); });
  acts.filter(a => a.date >= from && a.date < today).forEach(a => {
    const r = comp[a.id];
    if (r && P[r.code] && (r.key || r.code === 'LONG')) {
      ev.push({ date: a.date, fam: r.code, a, status: r.status, mapped: r.lv != null ? r.lv : null, scored: true });
    } else if (!r) {
      const x = _progFamOf(a, c);
      if (x) ev.push({ date: a.date, fam: x.fam, a, status: 'completed', mapped: _progMap(x.fam, x.work) });
    }
  });
  ev.sort((x, y) => x.date.localeCompare(y.date) || (x.a ? 1 : 0) - (y.a ? 1 : 0));
  const clamp = v => Math.round(Math.min(10, Math.max(1, v)) * 20) / 20;      // 0.05 steps (decay is 0.25)
  // starting level: the median step of the family's rides in the window, at most 2 levels above the CTL default
  const seed = {};
  PROG_FAMS.forEach(f => {
    const L = ev.filter(e => e.fam === f && !e.missed && e.mapped != null).map(e => e.mapped).sort((x, y) => x - y);
    seed[f] = clamp(L.length ? Math.min(def + 2, L[(L.length - 1) >> 1]) : def);
  });
  const apply = e => {
    const p = P[e.fam], rpe = e.a ? FB.rpe[e.a.id] : null;
    const mapped = e.mapped != null ? e.mapped : p.level;
    if (!p.seeded && !e.missed) { p.level = seed[e.fam]; p.seeded = true; }
    p.weeks.add(_mondayOf(e.date));
    let d;
    if (e.missed || rpe === 5 || e.status === 'tooeasy' || e.status === 'missed') d = -0.5;
    else if (e.status === 'partly' || e.status === 'toohard' || rpe === 4) d = 0;
    else if (rpe === 1 || rpe === 2) d = 1;
    else d = _progInc(p.level) * (e.scored || rpe != null ? 1 : 0.5);
    if (!e.missed) p.n++;
    if (d < 0) p.level = clamp(p.level + d);
    else if (d > 0 && mapped >= p.level - 1) p.level = clamp(p.level + d);
  };
  const illDay = d => ['neck', 'body'].includes(FB.illness(d)) || (FB.blocked(d) && FB.blocked(d).reason === 'illness');
  let k = 0, illRun = 0;
  for (let d = from; d < today; d = _addDays(d, 1)) {
    if (d === ago) PROG_FAMS.forEach(f => { P[f].ago = P[f].level; });
    if (illDay(d)) illRun++;
    else { if (illRun >= 3) PROG_FAMS.forEach(f => { P[f].level = clamp(P[f].level - 1); }); illRun = 0; }
    while (k < ev.length && ev[k].date === d) apply(ev[k++]);
    const mon = _mondayOf(d);
    if (_addDays(mon, 6) === d && mon >= from) {               // a full week of the window ends: decay unless it was a hold week
      let tss = 0, off = 0;
      for (let i = 0; i < 7; i++) { const x = _addDays(mon, i); tss += (S.byDate[x] || { tss: 0 }).tss; if (illDay(x) || FB.blocked(x)) off++; }
      const ctl = (S.byDate[_addDays(mon, -1)] || st0).ctl;
      const hold = FB.easyWeeks.has(mon) || off >= 3 || tss < 0.6 * 7 * ctl;
      if (!hold) PROG_FAMS.forEach(f => { const p = P[f]; if (p.seeded && !p.weeks.has(mon)) p.level = clamp(p.level - 0.25); });
    }
  }
  while (k < ev.length) apply(ev[k++]);
  const out = {};
  PROG_FAMS.forEach(f => {
    const p = P[f], was = p.ago != null ? p.ago : def, step = PROG_LADDER[f][_progIdx(f, p.level)];
    out[f] = { level: p.level, trend: p.level - was >= 0.5 ? 'up' : p.level - was <= -0.5 ? 'down' : 'steady',
               source: p.seeded ? 'history' : 'default', sessions: p.n,
               next: { level: step.lv, name: _progLabel(f, step) } };
  });
  return out;
}
const _progOut = (P, grv) => P ? Object.fromEntries(PROG_FAMS.filter(f => f !== 'GRV' || grv || P.GRV.sessions > 0).map(f => [f === 'LONG' ? 'long' : f.toLowerCase(), {
  level: P[f].level, levelText: `${PROG_NAME[f]} level ${_progLvTxt(P[f].level)}`, trend: P[f].trend, source: P[f].source,
  sessions: P[f].sessions, next: P[f].next }])) : undefined;

// ── Session formats: weekly rotation (variety) ────────────────────────────────
// Which format a family's key session takes in a week. Weight per format = phase × race demand × limiter:
//   phase: base weeks lean on 30/15s, 30/30s, hard starts and long threshold blocks / over-unders; build, peak and weeks
//     without an A race use the full mix. Taper and race weeks keep the classic format.
//   race demand (the A race of that week's phase, _fmtRaceKind): punchy (crit, short road race, MTB, punchy gravel),
//     long climbs (hilly gran fondo or road race), time trial (TT, triathlon), long and steady (long flat gravel or
//     gran fondo). Build weeks take the square root of the race factor, peak weeks all of it, base weeks none.
//   limiter (_fmtLimiter): 90-day bests against FTP, compared with a typical rider from the Power tab's profile table.
// The weights feed a smooth weighted round-robin that runs week by week from FMT_EPOCH, so each Monday has one fixed
// format (stable across reloads, future weeks of the Plan tab included): never last week's format, at least three
// formats in any four weeks, and a category (VO2: short-short / long reps; THR: over-unders / descending or surges)
// with 20 % or more of the weight at least once in any four weeks.
// The gravel family (GRV, B78) and the anaerobic family (AN) rotate the same way (B90 follow-up): GRV across 30/30 surges
// (classic), low-cadence torque, tempo with surges, sweet spot with sprints, other surge sets and sweet spot into surges
// (categories: surge sets / steady work with kicks); AN across full-recovery reps (classic), sets of short efforts,
// attack and hold, descending efforts. Weak fatigue resistance (the limiter's durability flag) weights the surge formats
// up, the race demand weights the formats that fit the race; neither fixes a format.
const FMT_FAMS = ['VO2', 'THR', 'SST', 'AN', 'GRV'];
const FMT_ORDER = { VO2: ['long', '3030', 'hs', '3015', 'mix', '4020', 'kick', '6060', 'vdesc', 'tv'], THR: ['long', 'ou', 'desc', 'surge', 'sup', 'tprog', 'cc', 'ttt', 'tv2'],
  SST: ['steady', 'burst', 'prog', 'sstu', 'cad', 'sstt'], AN: ['reps', 'sets', 'hold', 'adesc', 'apyr'], GRV: ['3030', 'torque', 'tsurge', 'sprint', 'ss', 'sfin'] };
const FMT_CLASSIC = { VO2: 'long', THR: 'long', SST: 'steady', AN: 'reps', GRV: '3030' };
const FMT_CAT = { VO2: [['3015', '3030', '4020', '6060'], ['long', 'hs', 'mix', 'kick', 'vdesc', 'tv']], THR: [['ou', 'cc'], ['desc', 'surge', 'tprog', 'tv2']], SST: [],
  AN: [], GRV: [['3030', 'ss', 'sfin'], ['torque', 'tsurge', 'sprint']] };
const FMT_PHASE = {
  general: { VO2: { long: 1, hs: 1, '3015': 1, '3030': 1, '4020': 1, mix: 1, kick: 1, '6060': 1, vdesc: 0.9, tv: 0.8 }, THR: { long: 1, ou: 1.2, desc: 1, surge: 0.8, sup: 0.8, tprog: 1, cc: 0.9, ttt: 0.8, tv2: 0.8 }, SST: { steady: 1, burst: 0.8, prog: 0.8, sstu: 0.9, cad: 0.8, sstt: 0.8 },
             AN: { reps: 1, sets: 1, hold: 1, adesc: 0.9, apyr: 0.9 }, GRV: { '3030': 1, torque: 1, tsurge: 1, sprint: 1, ss: 0.9, sfin: 0.9 } },
  base: { VO2: { long: 0.8, hs: 1.3, '3015': 1.3, '3030': 1.3, '4020': 0.6, mix: 0.6, kick: 0.7, '6060': 1.2, vdesc: 0.8, tv: 0.6 }, THR: { long: 1.4, ou: 1.3, desc: 0.7, surge: 0.5, sup: 0.6, tprog: 1.1, cc: 1, ttt: 1.2, tv2: 0.5 }, SST: { steady: 1.4, burst: 0.5, prog: 0.8, sstu: 1, cad: 1.2, sstt: 0.6 },
          AN: { reps: 1.2, sets: 0.9, hold: 1, adesc: 0.8, apyr: 0.8 }, GRV: { '3030': 0.8, torque: 1.3, tsurge: 1.2, sprint: 1, ss: 0.7, sfin: 0.7 } },
};
const FMT_RACE = {
  punchy: { VO2: { long: 0.3, hs: 0.5, '3015': 2.2, '3030': 2.8, '4020': 2.8, mix: 1.8, kick: 2.4, '6060': 2.6, vdesc: 0.6, tv: 1.4 }, THR: { long: 0.4, ou: 2, desc: 0.7, surge: 3, sup: 0.7, tprog: 0.5, cc: 0.8, ttt: 0.4, tv2: 2.8 }, SST: { steady: 0.6, burst: 2.2, prog: 1, sstu: 1, cad: 0.6, sstt: 1.4 },
            AN: { reps: 1, sets: 1.6, hold: 1.8, adesc: 1.2, apyr: 1.2 }, GRV: { '3030': 2, torque: 0.6, tsurge: 1, sprint: 2, ss: 2.2, sfin: 1.5 } },
  climbs: { VO2: { long: 2.2, hs: 2, '3015': 0.5, '3030': 0.4, '4020': 0.3, mix: 1, kick: 0.8, '6060': 0.4, vdesc: 1.6, tv: 1.2 }, THR: { long: 2.2, ou: 0.9, desc: 2, surge: 0.3, sup: 2, tprog: 2.2, cc: 1.8, ttt: 2.2, tv2: 0.7 }, SST: { steady: 1.6, burst: 0.5, prog: 1.4, sstu: 1.3, cad: 1.8, sstt: 1.3 },
            AN: { reps: 1.2, sets: 0.8, hold: 1.4, adesc: 1, apyr: 1.2 }, GRV: { '3030': 0.8, torque: 2.2, tsurge: 1.4, sprint: 1, ss: 0.6, sfin: 1.2 } },
  tt: { VO2: { long: 2.2, hs: 1.4, '3015': 0.5, '3030': 0.3, '4020': 0.3, mix: 0.6, kick: 0.4, '6060': 0.4, vdesc: 1.4, tv: 1.4 }, THR: { long: 2.5, ou: 1.2, desc: 0.8, surge: 0.2, sup: 2.2, tprog: 2.5, cc: 2, ttt: 2.5, tv2: 0.4 }, SST: { steady: 1.8, burst: 0.3, prog: 1.4, sstu: 1.4, cad: 1.2, sstt: 1.4 },
        AN: { reps: 1, sets: 0.8, hold: 1.2, adesc: 1, apyr: 1 }, GRV: { '3030': 0.6, torque: 1.5, tsurge: 1.5, sprint: 0.6, ss: 0.6, sfin: 0.8 } },
  flatlong: { VO2: { long: 1.2, hs: 1, '3015': 1, '3030': 1.2, '4020': 0.8, mix: 1, kick: 1, '6060': 1, vdesc: 1, tv: 1.2 }, THR: { long: 2, ou: 0.9, desc: 1, surge: 1.8, sup: 0.6, tprog: 1.4, cc: 1.4, ttt: 1.8, tv2: 1.2 }, SST: { steady: 1.8, burst: 1.3, prog: 1.2, sstu: 1.4, cad: 1, sstt: 1.4 },
              AN: { reps: 1, sets: 1.2, hold: 1.3, adesc: 1, apyr: 1 }, GRV: { '3030': 1, torque: 1.2, tsurge: 2, sprint: 1, ss: 0.8, sfin: 1.8 } },
};
const FMT_LIM = {
  vo2: { VO2: { long: 1.8, hs: 2, '3015': 0.8, '3030': 0.7, '4020': 0.7, mix: 1.1, vdesc: 1.6, tv: 1.3, kick: 1.2, '6060': 0.8 }, GRV: { '3030': 1.4, ss: 1.3 } },
  thr: { VO2: { long: 0.6, hs: 0.6, '3015': 1.3, '3030': 1.3, '4020': 1.3, '6060': 1.3, kick: 0.8, vdesc: 0.8 },
         THR: { long: 1.6, desc: 1.5, sup: 1.6, surge: 0.7, ou: 0.9, tprog: 1.5, cc: 1.4, ttt: 1.5, tv2: 0.8 }, SST: { steady: 1.3, prog: 1.3, sstu: 1.2, sstt: 1.3, cad: 1.2 },
         AN: { hold: 1.3 }, GRV: { tsurge: 1.3, torque: 1.2, sprint: 1.2 } },
  ana: { VO2: { long: 0.7, hs: 0.8, '3015': 1.6, '3030': 1.6, '4020': 1.8, mix: 1.2, '6060': 1.6, kick: 1.5, vdesc: 0.9, tv: 0.8 },
         AN: { reps: 1.4, sets: 1.4, adesc: 1.3, apyr: 1.3 }, GRV: { ss: 1.4, sprint: 1.4, '3030': 1.2 } },
  // weak fatigue resistance (B78): the surge formats of the gravel session lead, most of all the surges on tired legs
  dur: { VO2: { mix: 1.4, tv: 1.3 }, THR: { surge: 1.6, tv2: 1.6 }, SST: { burst: 1.3, sstt: 1.5 }, AN: { hold: 1.3 },
         GRV: { '3030': 2, ss: 1.8, sfin: 2.2 } },
};
const FMT_LABEL = { VO2: { long: 'Long intervals', hs: 'Hard starts', '3015': '30/15s', '3030': '30/30s', '4020': '40/20s', mix: 'Mixed set', pyr: 'Pyramid',
                          kick: 'Kicks', '6060': '60/60s', vdesc: 'Descending reps', tv: 'Threshold into VO2max' },
  THR: { long: 'Long blocks', ou: 'Over-unders', desc: 'Descending blocks', surge: 'Surges', sup: 'Short reps above threshold',
         tprog: 'Progressive blocks', cc: 'Criss-cross', ttt: 'Tempo to threshold', tv2: 'VO2max finisher' },
  SST: { steady: 'Steady', burst: 'Bursts', prog: 'Progressive', sstu: 'Tempo changes', cad: 'Low cadence', sstt: 'Threshold finish' },
  AN: { reps: 'Full recovery', sets: 'Short sets', hold: 'Attack and hold', adesc: 'Descending efforts', apyr: 'Pyramid' },
  GRV: { '3030': '30/30 surges', torque: 'Low cadence', tsurge: 'Tempo surges', sprint: 'Short sprints', ss: 'Surge sets', sfin: 'Surges on tired legs' } };
const FMT_WHY = { punchy: 'your race has short climbs and attacks', climbs: 'your race has long climbs', tt: 'your race asks for long, steady power',
  flatlong: 'your race is long and mostly steady', vo2: 'your 5-min power is the limiter', thr: 'your 5-min power is strong, threshold is the limiter',
  ana: 'your 1-min power is the limiter', dur: 'your power fades late in long rides', base: 'base phase, aerobic work first',
  taper: 'taper, the format you know', rot: "this week's turn in the rotation" };
const FMT_EPOCH = '2020-01-06';                           // a Monday: the rotation runs from here
const FMT_SHORTSHORT = ['3015', '3030', '4020', '6060'];
// session name, IF estimate and the one-sentence tail of the description per format (pyr = the pyramid steps of mix)
const FMT_NAME = { VO2: { long: 'VO2max intervals', hs: 'VO2max hard starts', '3015': 'VO2max 30/15s', '3030': 'VO2max 30/30s', '4020': 'VO2max 40/20s',
                          mix: 'VO2max mixed set', pyr: 'VO2max pyramid', kick: 'VO2max with kicks', '6060': 'VO2max 60/60s', vdesc: 'VO2max descending', tv: 'Threshold into VO2max' },
                   THR: { long: 'Threshold intervals', ou: 'Threshold over-unders', surge: 'Threshold with surges', sup: 'Above-threshold intervals',
                          tprog: 'Threshold progressive blocks', cc: 'Threshold criss-cross', ttt: 'Tempo to threshold', tv2: 'Threshold with a VO2max finisher' },
                   SST: { steady: 'Sweet spot', burst: 'Sweet spot with bursts', prog: 'Progressive sweet spot', sstu: 'Tempo and sweet spot changes',
                          cad: 'Low-cadence sweet spot', sstt: 'Sweet spot with a threshold finish' },
                   AN: { reps: 'Anaerobic intervals', sets: 'Anaerobic sets', hold: 'Attack and hold', adesc: 'Anaerobic descending', apyr: 'Anaerobic pyramid' },
                   GRV: { '3030': 'Gravel surges 30/30', torque: 'Low-cadence torque', tsurge: 'Tempo with surges', sprint: 'Sweet spot with sprints', sfin: 'Sweet spot into surges' } };
const FMT_IF = { VO2: { long: 0.84, hs: 0.85, '3015': 0.83, '3030': 0.80, '4020': 0.82, mix: 0.83, pyr: 0.83, kick: 0.85, '6060': 0.82, vdesc: 0.84, tv: 0.85 },
                 THR: { long: 0.86, ou: 0.87, desc: 0.86, surge: 0.86, sup: 0.86, tprog: 0.87, cc: 0.86, ttt: 0.86, tv2: 0.87 },
                 AN: { reps: 0.80, sets: 0.80, hold: 0.82, adesc: 0.80, apyr: 0.80 }, GRV: { '3030': 0.80, ss: 0.80, torque: 0.82, tsurge: 0.82, sprint: 0.82, sfin: 0.83 } };
const FMT_TAIL = {
  VO2: { long: 'Last rep should match the first.',
         hs: 'The hard start gets you to full effort fast; then hold the rest of the rep steady.',
         '3015': 'The short rests keep you working near your limit for the whole set. Every set as strong as the first.',
         '3030': 'Equal work and rest: hold the same power on every 30 s, from the first to the last.',
         '4020': 'Longer efforts with short rests: the last ones get hard, keep them even.',
         mix: 'The 30/30s open the session and the longer reps finish it, like attacks followed by a hard climb.',
         pyr: 'Pace the long reps in the middle so the way down is as strong as the way up.',
         kick: 'Hold the rep steady, then kick for the line at the end, like a sprint after a hard climb.',
         '6060': 'One minute on, one minute off: even power on every rep, from the first to the last.',
         vdesc: 'Shorter reps, higher targets: the last ones are the hardest, so start controlled.',
         tv: 'The threshold block tires you first, the VO2max reps then ask for power on tired legs.' },
  THR: { long: 'Smooth, seated, 85–95 rpm.',
         ou: 'The overs build up fatigue; the unders teach you to clear it while still riding hard.',
         desc: 'Shorter blocks, higher targets: finish the last one strongest.',
         surge: 'Settle back to threshold straight after each surge, like closing a gap and holding the pace.',
         sup: 'Slightly above threshold with short rests: hard, but every rep should be even.',
         tprog: 'Each block steps up in thirds: start just under threshold and finish just over it.',
         cc: 'One long effort that switches between sweet spot and just above threshold: settle quickly after each change.',
         ttt: 'A long steady effort that finishes at threshold, like the end of a long climb.',
         tv2: 'Threshold first, then a few hard minutes on tired legs, like a race finale.' },
  SST: { steady: '', burst: 'Short bursts in a steady effort, like a rise in the road.', prog: 'Start controlled and finish each block at the top of the range.',
         sstu: 'Tempo and sweet spot in turns: change pace smoothly and keep pedalling steady.',
         cad: 'Big gear, seated and smooth, like a long climb. Ease off if your knees complain.',
         sstt: 'Sweet spot that finishes at threshold: the last minutes of each block are the hardest.' },
  AN: { reps: 'Short, hard efforts like an attack or a short climb. Recover fully; every rep as strong as the first.',
        sets: 'Short efforts with short rests, like repeated attacks. Every set as strong as the first.',
        hold: 'Attack hard, then hold just above threshold, like bridging to a group and staying with it.',
        adesc: 'Shorter reps, higher targets: the last ones are the hardest, so start controlled.',
        apyr: 'Pace the long reps in the middle so the way down is as strong as the way up.' },
  GRV: { torque: 'Big gear, smooth and seated, like a long rough climb. Ease off if your knees complain.',
         '3030': 'Like the repeated accelerations of a gravel race. Every surge as strong as the first.',
         ss: 'Like the repeated accelerations of a gravel race. Every surge as strong as the first.',
         sprint: 'Sprint out of the saddle, then settle straight back into sweet spot: the race pattern of a short kicker.',
         tsurge: 'Steady tempo with short surges, like closing gaps in a group on gravel.',
         sfin: 'The sweet spot tires you first, then the surges come on tired legs, like the end of a long gravel race.' },
};
// main set in seconds: reps × (on + off), blocks plus the gaps between them
const _kMainS = k => k.blocks ? k.blocks.reduce((a, b) => a + b.reps * (b.onS + b.offS), 0) + (k.blocks.length - 1) * (k.gapS || 0) : k.reps * (k.onS + k.offS);

// ── Session variants (no repeat within 12 weeks) ──
// Each format has up to FMT_K[fam] structurally different variants per level ("slots"): slot 0 is the classic step
// (classic formats) or the shape closest to it;
// the others come from a grid of shapes per format (rep length, rep count, sub pattern, block shape), taken round robin
// over the levels among the shapes within ±15 % (±19 % only where the grid has nothing closer) of the classic step's work
// above the family's floor (FMT_FLOOR) and within 14 min of its main set. A shape is used at most once per format ladder
// (all levels, all slots), so family + format + slot + level names one workout, and two different (format, slot) pairs
// are different workouts (see _kDiffers, _kNear below). Pool per level: VO2 29-35, THR 36-47, SST 30-37 workouts.
// The rotation (_fmtStep) caps each format at its variants for the week's ladder step (and the step below) per 13 weeks
// and takes variant (count mod variants), so a format twice within 12 weeks at one level is two variants; neighbouring
// levels have no near-identical variants. The replay runs from FMT_EPOCH per ladder step, needs no stored history, and the
// Plan tab's future weeks follow the same rule.
const FMT_K = { VO2: 8, THR: 8, SST: 8, AN: 8, GRV: 8 };
const FMT_NEAR_LV = 1;                                   // no near-identical variant of a format within this many ladder steps
const FMT_FLOOR = { VO2: 1.0, THR: 0.92, SST: 0.85, AN: 1.0, GRV: 0.80 };
// GRV and AN mix efforts of very different intensity (30 s surges and long tempo, sprints and threshold holds), so their
// work weights the intensity squared (seconds × fraction of FTP²), close to how training stress counts it
const FMT_WEXP = { AN: 2, GRV: 2 };
// the workout's structure without targets (kf nudges, venue and mode change targets only): the signature of a session
const _kSig = k => JSON.stringify(k.blocks ? [k.blocks.map(b => [b.reps, b.onS, b.offS, b.sub ? [b.sub.n, b.sub.aS, b.sub.bS, b.sub.kind] : 0]), k.gapS || 0]
  : [k.reps, k.onS, k.offS, k.sub ? [k.sub.n, k.sub.aS, k.sub.bS, k.sub.kind] : 0, ...(k.cad ? [k.cad] : [])]);   // (the cadence band: gravel torque)
// work above the floor, seconds × fraction of FTP (the target range's middle, as in the workout profile)
function _kWork(fam, k) {
  const fl = FMT_FLOOR[fam], e = FMT_WEXP[fam] || 1, pt = (s, p) => (p >= fl - 1e-9 ? s * Math.pow(p, e) : 0);
  const one = b => b.sub ? b.reps * b.sub.n * (pt(b.sub.aS, b.sub.aP) + pt(b.sub.bS, b.sub.bP)) : b.reps * pt(b.onS, b.lo != null && b.hi != null ? (b.lo + b.hi) / 2 : b.p);
  return k.blocks ? k.blocks.reduce((a, b) => a + one(b), 0) : one(k);
}
const _rg = (a, b, s = 1) => { const o = []; for (let x = a; x <= b + 1e-9; x += s) o.push(+x.toFixed(2)); return o; };
const _V3015v = (sets, n) => _PX(0, sets, 45 * n, _offFit(sets, 45 * n, 180), 1.20, 1.15, 1.25, { n, aS: 30, aP: 1.20, bS: 15, bP: 0.50, kind: '3015' });
const _VHSv = (reps, on, a) => _PX(0, reps, on * 60, (on <= 4 ? 3 : 4) * 60, 1.08, 1.05, 1.11, { n: 1, aS: a, aP: 1.25, bS: on * 60 - a, bP: 1.08, kind: 'hs' });
const _TOUv = (reps, n, a, b) => _PX(0, reps, n * (a + b), 300, 0.98, 0.95, 1.05, { n, aS: a, aP: 0.95, bS: b, bP: 1.05, kind: 'ou' });
const _TSGv = (reps, n, cyc, b) => _PX(0, reps, n * cyc * 60, 300, 0.96, 0.94, 0.98, { n, aS: cyc * 60 - b, aP: 0.96, bS: b, bP: 1.20, kind: 'surge' });
const _SBv = (reps, n, cyc, b) => _PX(0, reps, n * cyc * 60, cyc === 5 ? 300 : 240, 0.91, 0.88, 0.94, { n, aS: cyc * 60 - b, aP: 0.91, bS: b, bP: 1.30, kind: 'burst' });
// progressive: the first half (or two thirds) at 88 %, the rest at 94 %
const _SPv = (reps, on, off, q) => _PX(0, reps, on * 60, off * 60, 0.91, 0.87, 0.95, { n: 1, aS: Math.round(on * 60 * q), aP: 0.88, bS: on * 60 - Math.round(on * 60 * q), bP: 0.94, kind: 'prog' });
const _VSETv = (n, reps, r) => _PB(0, 'set', [{ reps: 1, onS: 60 * n, offS: 0, p: 1.20, lo: 1.15, hi: 1.25, sub: { n, aS: 30, aP: 1.20, bS: 30, bP: 0.55, kind: '3030' } },
                                              { reps, onS: r * 60, offS: r * 60, p: 1.12, lo: 1.06, hi: 1.18 }], 240);
const _DESC_T = [{ p: 1.02, lo: 1.00, hi: 1.04 }, { p: 0.98, lo: 0.96, hi: 1.00 }, { p: 0.95, lo: 0.93, hi: 0.97 }, { p: 0.93, lo: 0.91, hi: 0.95 }];
const _TDESCv = (mins, off) => _PB(0, 'desc', mins.map((m, i) => ({ reps: 1, onS: m * 60, offS: off * 60, ..._DESC_T[mins.length - 1 - i] })), 0);
const _flat = a => a.reduce((o, x) => o.concat(x), []);
// the formats added for a larger pool (60/60s, kicks, descending VO2max reps, threshold into VO2max; progressive threshold
// blocks, criss-cross, tempo to threshold, threshold with a VO2max finisher; tempo / sweet spot changes, low cadence,
// sweet spot with a threshold finish). Their ladders are generated like the variants (slot 0 = the closest to the classic step).
const _V6060 = (sets, n) => _PX(0, sets, 120 * n, 180, 1.15, 1.10, 1.20, { n, aS: 60, aP: 1.15, bS: 60, bP: 0.50, kind: '6060' });
const _VKICK = (reps, on) => _PX(0, reps, on * 60, (on <= 4 ? on : on % 1 ? 3.5 : 4) * 60, 1.10, 1.07, 1.13, { n: 1, aS: on * 60 - 30, aP: 1.10, bS: 30, bP: 1.30, kind: 'kick' });
const _VT = [{ p: 1.20, lo: 1.16, hi: 1.24 }, { p: 1.15, lo: 1.12, hi: 1.18 }, { p: 1.12, lo: 1.09, hi: 1.15 }, { p: 1.09, lo: 1.06, hi: 1.12 }, { p: 1.06, lo: 1.03, hi: 1.09 }, { p: 1.04, lo: 1.01, hi: 1.07 }, { p: 1.02, lo: 0.99, hi: 1.05 }];
const _VDESC = (mins, rounds) => { const off = Math.max(...mins) <= 3 ? 2 : 3;
  return _PB(0, 'vdesc', _flat(Array.from({ length: rounds }, () => mins.map((m, i) => ({ reps: 1, onS: m * 60, offS: off * 60, ..._VT[mins.length - 1 - i] })))), 0); };
const _VTV = (t, n, m) => _PB(0, 'tv', [{ reps: 1, onS: t * 60, offS: 0, p: 0.98, lo: 0.95, hi: 1.01 }, { reps: n, onS: m * 60, offS: (m <= 3 ? m : m - 1) * 60, p: 1.12, lo: 1.06, hi: 1.18 }], 300);
const _TPROG = (r, m) => { const a = m * 20, off = (m >= 18 ? 6 : 5) * 60;
  return _PB(0, 'tprog', _flat(Array.from({ length: r }, () => [{ reps: 1, onS: a, offS: 0, p: 0.95, lo: 0.93, hi: 0.97 }, { reps: 1, onS: a, offS: 0, p: 1.00, lo: 0.98, hi: 1.02 },
                                                               { reps: 1, onS: a, offS: off, p: 1.03, lo: 1.01, hi: 1.05 }])), 0); };
const _TCC = (reps, n, a, b) => _PX(0, reps, n * (a + b), 300, 0.95, 0.90, 1.05, { n, aS: a, aP: 0.92, bS: b, bP: 1.035, kind: 'cc' });
const _TTT = (reps, on, fin) => _PX(0, reps, on * 60, 300, 0.94, 0.90, 1.00, { n: 1, aS: (on - fin) * 60, aP: 0.92, bS: fin * 60, bP: 0.99, kind: 'ttt' });
const _TTV2 = (r, m, k, f = 60) => _PB(0, 'tv2', [{ reps: r, onS: m * 60, offS: (m <= 12 ? 3 : 5) * 60, p: 0.98, lo: 0.95, hi: 1.02 }, { reps: k, onS: f, offS: f, p: f > 60 ? 1.15 : 1.20, lo: f > 60 ? 1.10 : 1.15, hi: f > 60 ? 1.20 : 1.25 }], 0);
const _SSTU = (reps, n, a, b) => _PX(0, reps, n * (a + b), 300, 0.89, 0.84, 0.97, { n, aS: a, aP: 0.85, bS: b, bP: 0.95, kind: 'sstu' });
const _SCAD = (reps, on) => ({ ..._PX(0, reps, on * 60, (on <= 10 ? 4 : 5) * 60, 0.90, 0.88, 0.93), cad: [60, 70] });
const _SSTT = (reps, on, fin) => _PX(0, reps, on * 60, (on <= 15 ? 4 : 5) * 60, 0.92, 0.88, 0.99, { n: 1, aS: (on - fin) * 60, aP: 0.90, bS: fin * 60, bP: 0.98, kind: 'sstt' });
// AN (B90 follow-up): the target by effort length; sets of short efforts (the effort at most a third of each cycle);
// attack and hold (a 15-30 s attack, at most a third of the rep, then just above threshold); descending efforts in even
// steps with rising targets
const _AT = s => s <= 20 ? [1.60, 1.50, 1.70] : s <= 30 ? [1.50, 1.40, 1.60] : s <= 45 ? [1.40, 1.30, 1.50] : s <= 60 ? [1.30, 1.22, 1.38] : s <= 90 ? [1.25, 1.18, 1.32] : [1.20, 1.13, 1.27];
const _AREP = (reps, on) => { const [p, lo, hi] = _AT(on); return _PX(0, reps, on, on <= 30 ? 210 : on <= 60 ? 240 : on <= 90 ? 270 : 300, p, lo, hi); };
const _ASET = (sets, n, a, b) => { const [p, lo, hi] = _AT(a); return _PX(0, sets, n * (a + b), _offFit(sets, n * (a + b), 300), p, lo, hi, { n, aS: a, aP: p, bS: b, bP: 0.50, kind: 'ans' }); };
const _AHOLD = (reps, on, a) => { const ap = a <= 15 ? 1.50 : 1.40, p = +((a * ap + (on - a) * 1.03) / on).toFixed(3);
  return _PX(0, reps, on, _offFit(reps, on, on <= 120 ? 240 : 300), p, 1.00, 1.06, { n: 1, aS: a, aP: ap, bS: on - a, bP: 1.03, kind: 'ahold' }); };
const _ADESC = (secs, rounds) => { const off = secs[0] <= 60 ? 180 : 240;
  return _PB(0, 'adesc', _flat(Array.from({ length: rounds }, () => secs.map(x => { const [p, lo, hi] = _AT(x); return { reps: 1, onS: x, offS: off, p, lo, hi }; }))), 0); };
const _APYR = (secs, rounds) => ({ ..._ADESC(secs, rounds), bk: 'apyr' });
// one round of a set of blocks repeated in rounds (descending efforts, pyramids)
const _round = B => B.slice(0, Array.from(B, (_, i) => i + 1).find(p => B.length % p === 0 && B.every((b, j) => b.onS === B[j % p].onS)));
// GRV (B90 follow-up): torque reps in three cadence bands, sweet spot with 10-15 s sprints, tempo with 20-30 s surges,
// surge sets of other ratios, sweet spot straight into 30/30s
const _GTQ = (reps, on, cad) => ({ ..._PX(0, reps, on * 60, (on <= 6 ? 3 : on <= 9 ? 4 : 5) * 60, 0.875, 0.85, 0.90), cad });
const _GSP = (reps, on, cyc, b) => _PX(0, reps, on * 60, (on <= 12 ? 4 : 5) * 60, 0.91, 0.88, 0.94, { n: on * 60 / cyc, aS: cyc - b, aP: 0.91, bS: b, bP: b <= 10 ? 1.50 : 1.40, kind: 'sprint' });
const _GTS = (reps, on, cyc, b) => _PX(0, reps, on * 60, 300, 0.88, 0.85, 0.92, { n: on * 60 / cyc, aS: cyc - b, aP: 0.88, bS: b, bP: b <= 20 ? 1.20 : 1.15, kind: 'tsurge' });
const _GSS = (sets, n, a, b) => { const p = a <= 15 ? 1.25 : a <= 20 ? 1.30 : 1.15;
  return _PX(0, sets, n * (a + b), _offFit(sets, n * (a + b), 300), p, +(p - 0.05).toFixed(2), +(p + 0.05).toFixed(2), { n, aS: a, aP: p, bS: b, bP: a > b ? 0.60 : 0.55, kind: 'gss' }); };
const _GSF = (r, m, n) => _PB(0, 'sfin', _flat(Array.from({ length: r }, () => [{ reps: 1, onS: m * 60, offS: 0, p: 0.905, lo: 0.88, hi: 0.93 },
  { reps: 1, onS: n * 60, offS: 300, p: 1.20, lo: 1.15, hi: 1.25, sub: { n, aS: 30, aP: 1.20, bS: 30, bP: 0.55, kind: '3030' } }])), 0);
// A descending set a coach would write: 2 to 4 blocks, the last at least 6 min and 35 % of the first, every drop at least
// 2 min and the largest drop at most twice the smallest; two blocks at most 2 : 1
const _descOk = m => m[m.length - 1] >= 6 && m[m.length - 1] >= 0.35 * m[0] && (m.length > 2 || m[0] <= 2 * m[1]) &&
  m.slice(1).every((x, i) => m[i] - x >= 2) && Math.max(...m.slice(1).map((x, i) => m[i] - x)) <= 2 * Math.min(...m.slice(1).map((x, i) => m[i] - x));
const FMT_GRID = {
  VO2: {
    long: () => _flat(_rg(2, 6, 0.5).map(on => _rg(3, 10).map(r => _PV(0, r, on, on <= 3.5 ? on : on % 1 ? 3.5 : 4)))),
    // the hard start is at most a third of the rep
    hs: () => _flat(_rg(3, 6, 0.5).map(on => _flat(_rg(3, 10).map(r => [60, 90].filter(a => a <= on * 20).map(a => _VHSv(r, on, a)))))),
    '3015': () => _flat(_rg(2, 6).map(s => _rg(6, 20).map(n => _V3015v(s, n)))),
    '3030': () => _flat(_rg(2, 7).map(s => _rg(6, 24).map(n => _V3030(0, s, n)))),
    '4020': () => _flat(_rg(2, 7).map(s => _rg(5, 18).map(n => _V4020(0, s, n)))),
    mix: () => [..._flat(_rg(6, 20, 2).map(n => _flat(_rg(2, 7).map(r => [2, 3, 4, 5].map(m => _VSETv(n, r, m)))))),
                ..._flat(_rg(1, 3).map(a => _rg(a + 2, 7).map(b => _VPYR(0, [..._rg(a, b), ..._rg(a, b - 1).reverse()]))))],
    kick: () => _flat(_rg(3, 6, 0.5).map(on => _rg(3, 10).map(r => _VKICK(r, on)))),
    '6060': () => _flat(_rg(2, 7).map(s => _rg(3, 16).map(n => _V6060(s, n)))),
    // descending reps in 1- or 2-min steps (6-5-4-3-2-1 ... 4-2), once or twice through
    vdesc: () => { const o = [];
      for (const a of _rg(3, 7)) for (const st of [1, 2]) for (const b of _rg(1, a - 2 * st)) { const m = _rg(b, a, st).reverse(); if (m.length >= 3 || st === 2 && m.length >= 2)
        for (const k of [1, 2, 3]) if (k * m.reduce((x, y) => x + y, 0) <= 40) o.push(_VDESC(m, k)); }
      return o; },
    tv: () => _flat([8, 10, 12].map(t => _flat(_rg(2, 8).map(n => [2, 3, 4, 5].map(m => _VTV(t, n, m)))))),
  },
  THR: {
    long: () => _flat([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 22, 24, 25, 28, 30, 35, 40].map(on => _rg(2, 6).map(r => _PT(0, r, on, on <= 12 ? 3 : on <= 20 ? 5 : on <= 25 ? 6 : 8)))),
    ou: () => _flat(_rg(2, 5).map(r => _flat(_rg(2, 8).map(n => [[120, 60], [180, 60], [60, 60], [90, 30]].map(([a, b]) => _TOUv(r, n, a, b)))))),
    desc: () => { const M = _rg(6, 30), o = [];
      for (const a of M) for (const b of M) if (b < a) { if (_descOk([a, b])) o.push(_TDESCv([a, b], a >= 20 ? 5 : 4));
        for (const c of M) if (c < b) { if (_descOk([a, b, c])) o.push(_TDESCv([a, b, c], a >= 20 ? 5 : 4));
          for (const d of M) if (d < c && a <= 22 && _descOk([a, b, c, d])) o.push(_TDESCv([a, b, c, d], 4)); } }
      return o; },
    surge: () => _flat(_rg(2, 5).map(r => _flat(_rg(2, 10).map(n => [3, 4, 5, 6].map(cy => _TSGv(r, n, cy, 30)))))),
    sup: () => _flat(_rg(4, 8).map(on => _rg(3, 10).map(r => _TSUP(0, r, on, on <= 5 ? 3 : 2)))),
    tprog: () => _flat(_rg(9, 30, 3).map(m => _rg(1, 5).map(r => _TPROG(r, m)))),
    // criss-cross: 20-40 min continuous, 2-4 min at 92 % and 1-2 min at 103-104 %
    cc: () => _flat([1, 2].map(r => _flat([120, 180, 240].map(a => _flat([60, 90, 120].filter(b => b < a).map(b =>
      _rg(1, 20).filter(n => n * (a + b) >= 1200 && n * (a + b) <= 2400 && n * (a + b) % 60 === 0).map(n => _TCC(r, n, a, b)))))))),
    ttt: () => _flat([1, 2, 3].map(r => _flat(_rg(18, 45).map(on => _rg(6, 12).filter(f => f <= on / 3).map(f => _TTT(r, on, f)))))),
    tv2: () => _flat(_rg(2, 4).map(r => _flat(_rg(6, 20).map(m => [[3, 60], [4, 60], [5, 60], [2, 120], [3, 120]].map(([k, f]) => _TTV2(r, m, k, f)))))),
  },
  SST: {
    steady: () => _flat([..._rg(8, 25), 28, 30, 35, 40, 45].map(on => _rg(2, 6).map(r => _PSS(0, r, on, on <= 12 ? 4 : on <= 20 ? 5 : 6)))),
    burst: () => _flat(_rg(2, 6).map(r => _flat(_rg(2, 12).map(n => [3, 4, 5, 6].map(cy => _SBv(r, n, cy, 15)))))),
    prog: () => _flat([..._rg(8, 25), 28, 30, 35, 40].map(on => _flat(_rg(2, 6).map(r => [1 / 2, 2 / 3, 3 / 4].map(q => _SPv(r, on, on <= 12 ? 4 : on <= 20 ? 5 : 6, q)))))),
    sstu: () => _flat(_rg(2, 4).map(r => _flat([180, 240, 300, 360].map(a => _flat([60, 120, 180].filter(b => b <= a / 1.5).map(b =>
      _rg(1, 10).filter(n => n * (a + b) >= 600 && n * (a + b) <= 1800 && n * (a + b) % 60 === 0).map(n => _SSTU(r, n, a, b)))))))),
    cad: () => _flat(_rg(5, 25).map(on => _rg(2, 8).map(r => _SCAD(r, on)))),
    sstt: () => _flat(_rg(8, 40).map(on => _flat(_rg(1, 5).map(r => _rg(2, 8).filter(f => f <= on / 3).map(f => _SSTT(r, on, f)))))),
  },
  AN: {
    reps: () => _flat([20, 30, 40, 45, 60, 90, 120].map(on => _rg(3, 15).map(r => _AREP(r, on)))),
    sets: () => _flat(_rg(2, 6).map(sv => _flat([[15, 45], [20, 40], [30, 60], [20, 60], [30, 90], [40, 80], [45, 90]].map(([a, b]) => _rg(3, 12).filter(n => n * (a + b) % 60 === 0).map(n => _ASET(sv, n, a, b)))))),
    hold: () => _flat(_rg(2, 10).map(r => _flat([60, 90, 120, 150, 180, 240, 300].map(on => [15, 30].filter(a => a <= on / 3).map(a => _AHOLD(r, on, a)))))),
    adesc: () => _flat([[60, 45, 30], [60, 40, 20], [90, 60, 30], [45, 30, 15], [60, 45, 30, 15], [120, 90, 60, 30], [90, 75, 60, 45], [120, 90, 60], [75, 60, 45, 30],
                         [90, 70, 50, 30], [80, 60, 40, 20], [100, 80, 60, 40], [60, 50, 40, 30, 20], [120, 100, 80, 60], [45, 35, 25, 15], [90, 60], [120, 60],
                         [75, 50, 25], [100, 75, 50, 25], [150, 100, 50], [60, 30], [80, 40], [120, 80, 40], [150, 120, 90, 60]].map(m => _rg(1, 4).map(k => _ADESC(m, k)))),
    apyr: () => _flat([[15, 30, 45, 30, 15], [20, 40, 60, 40, 20], [30, 60, 90, 60, 30], [15, 30, 45, 60, 45, 30, 15], [30, 45, 60, 45, 30], [30, 60, 30],
                       [45, 90, 45], [60, 120, 60], [40, 80, 120, 80, 40], [30, 60, 90, 120, 90, 60, 30], [60, 90, 120, 90, 60], [20, 40, 60, 80, 60, 40, 20]].map(m => _rg(1, 4).map(k => _APYR(m, k)))),
  },
  GRV: {
    '3030': () => _flat(_rg(2, 6).map(sv => _rg(4, 14).map(n => _PG3(0, sv, n)))),
    // the cadence band goes with the shape (55-65, 50-60 and 60-70 rpm in turn), so torque variants also differ in cadence
    torque: () => _flat(_rg(2, 10).map(r => _rg(3, 16).map(on => _GTQ(r, on, [[55, 65], [50, 60], [60, 70]][(r + on) % 3])))),
    tsurge: () => _flat(_rg(1, 5).map(r => _flat(_rg(6, 30).map(on => _flat([120, 180, 240, 300].filter(cy => on * 60 % cy === 0).map(cy => [20, 30].map(b => _GTS(r, on, cy, b)))))))),
    sprint: () => _flat(_rg(1, 5).map(r => _flat(_rg(4, 20).map(on => _flat([90, 120, 180].filter(cy => on * 60 % cy === 0).map(cy => [10, 15].map(b => _GSP(r, on, cy, b)))))))),
    ss: () => _flat(_rg(2, 6).map(sv => _flat([[20, 40], [40, 20], [15, 15]].map(([a, b]) => _rg(4, 28).filter(n => n * (a + b) % 60 === 0 && n * (a + b) <= 840).map(n => _GSS(sv, n, a, b)))))),
    sfin: () => _flat(_rg(1, 4).map(r => _flat([6, 8, 10, 12, 15, 20].map(m => _rg(3, 8).map(n => _GSF(r, m, n)))))),
  },
};
// Two workouts of one format compared as an athlete would: the units (reps or sets, or the blocks) and the pattern inside
// a rep (over-under ratio, which blocks are 30/30 sets). A shorter start, a 5-10 s shift of a surge or burst, or a minute
// more rest do not make a different workout.
const _kUnits = k => k.blocks ? k.blocks.map(b => [b.reps, b.onS]) : [[k.reps, k.onS != null ? k.onS : k.on * 60]];
const _kPat = k => k.blocks ? k.blocks.map(b => (b.sub ? 's' : 'b')).join('') : !k.sub ? ''
  : k.sub.kind === 'sprint' ? ({ 90: 'f', 120: 'm', 180: 's' })[k.sub.aS + k.sub.bS] : k.sub.kind === 'tsurge' ? ({ 120: 'f', 180: 'm', 240: 'm', 300: 's' })[k.sub.aS + k.sub.bS]   // gravel: a sprint or surge every 1.5-2, 3-4 or 5 min
  : k.sub.kind === 'ahold' ? (k.sub.aS >= 25 ? 'al' : 'as')
  : ['ou', 'cc', 'sstu', 'gss', 'ans', 'rou', 'ralt', 'rmp', 'circ', 'rflt', 'rfart'].includes(k.sub.kind) ? `${k.sub.aS}/${k.sub.bS}` : ['surge', 'burst'].includes(k.sub.kind) ? ({ 180: 'f', 240: 'm', 300: 'm', 360: 's' })[k.sub.aS + k.sub.bS]
  : ['prog', 'rtprog'].includes(k.sub.kind) ? `${Math.round(k.sub.aS / (k.sub.aS + k.sub.bS) * 6)}`
  : ['rprog', 'rtthr'].includes(k.sub.kind) ? `f${Math.round(k.sub.bS / (k.sub.aS + k.sub.bS) * 8)}` : '';   // B91: the finish's share in eighths   // over-under ratio; a surge or burst every 3, 4-5 or 6 min; the progressive split
const _rel = (a, b) => Math.abs(a - b) / Math.max(a, b);
// near-identical (the 12-week rule): same pattern, same reps or sets in every unit, every length within ±15 %
const _kNear = (s, t) => { const A = _kUnits(s), B = _kUnits(t);
  return _kPat(s) === _kPat(t) && (s.sub && s.sub.kind) === (t.sub && t.sub.kind) && A.length === B.length && A.every(([r, l], i) => r === B[i][0] && _rel(l, B[i][1]) <= 0.15); };
// meaningfully different (variants of one level): another pattern or block count, or a unit with another rep count and a
// rep (set, block) length at least 20 % different (a single block: the length alone)
// (runs, B91: a rep length more than 15 % different, so 1000 and 1200 m reps or 8 and 10 min blocks are different workouts)
const _kDiffers = (s, t, th = 0.2) => { const A = _kUnits(s), B = _kUnits(t);
  return _kPat(s) !== _kPat(t) || A.length !== B.length || A.some(([r, l], i) => (r !== B[i][0] || r === 1) && _rel(l, B[i][1]) >= th); };
// Runs (B91): the classic ladder is RUN_LADDER, the main set need not be whole minutes (distance reps), and X collects the
// variants of the family's other formats: a run variant is never near-identical to one of them at any level (both by
// distance or both by time: 5 × 1000 m on a track and 5 × 4 min on any loop are different workouts).
const _kDist = k => !!(k.m || (k.blocks && k.blocks.some(b => b.m)));
function _fmtVariants(fam, fmt, X) {
  const R = fam[0] === 'R', CL = R ? RFMT_CLASSIC : FMT_CLASSIC;
  const C = R ? RUN_LADDER[fam] : PROG_CLASSIC[fam], K = FMT_K[fam], classic = fmt === CL[fam];
  const cands = (R ? RFMT_GRID : FMT_GRID)[fam][fmt](), chosen = [];
  const L = C.map((c, i) => {
    const wR = _kWork(fam, c), dR = _kMainS(c);
    const ok = cands.filter(s => Math.abs(_kWork(fam, s) / wR - 1) <= 0.19 && Math.abs(_kMainS(s) - dR) <= 840 && (R || _kMainS(s) % 60 === 0) &&
                                 !(X && X.some(x => _kDist(x.s) === _kDist(s) && _kNear(s, x.s))))
      .map(s => ({ s, d: Math.abs(_kWork(fam, s) / wR - 1) + Math.abs(_kMainS(s) - dR) / 3600 + (Math.abs(_kWork(fam, s) / wR - 1) > 0.15 ? 1 : 0) }))
      .sort((x, y) => x.d - y.d || _kSig(x.s).localeCompare(_kSig(y.s)));
    if (classic) chosen.push({ i, s: c });
    return { lv: c.lv, ok, out: classic ? [c] : [] };
  });
  // round robin over the levels: a variant differs meaningfully from the others of its level and is not near-identical to
  // any variant of this format within two levels (levels move about half a step a week, so 12 weeks span a few steps)
  const fits = (x, i, s) => x.out.every(t => _kDiffers(s, t, R ? 0.151 : 0.2)) && chosen.every(c => _kSig(c.s) !== _kSig(s) && (Math.abs(c.i - i) > (R ? RFMT_NEAR_LV : FMT_NEAR_LV) || !_kNear(s, c.s)));
  // (runs: the top levels first, where the grids end and fewer shapes fit)
  const LO = R ? L.map((x, i) => [x, i]).reverse() : L.map((x, i) => [x, i]);
  for (let r = classic ? 1 : 0; r < K; r++) LO.forEach(([x, i]) => {
    if (x.out.length < r) return;                          // this level ran out
    const pick = x.ok.find(({ s }) => fits(x, i, s));
    if (!pick) return;
    chosen.push({ i, s: pick.s }); x.out.push({ ...pick.s, lv: x.lv, fmt });
  });
  if (X) chosen.forEach(x => X.push(x));
  return L.map(x => x.out);
}
// Variant pools are built on first use, one family at a time (not at load): building them all takes several hundred
// ms of CPU, which broke the Worker's startup limit (engine 36). Same values, same order; only the timing changes.
function _lazy(keys, build, target) {
  const o = target || {};
  keys.forEach(k => { let v; Object.defineProperty(o, k, { enumerable: true, configurable: true, get() { return v || (v = build(k)); } }); });
  return o;
}
// the hand-written classic ladders as written (PROG_FMT's classic entry is replaced by its generated slot 0 below)
const PROG_CLASSIC = Object.fromEntries(FMT_FAMS.map(fam => [fam, PROG_FMT[fam][FMT_CLASSIC[fam]]]));
const PROG_VAR = _lazy(FMT_FAMS, fam => Object.fromEntries(FMT_ORDER[fam].map(f => [f, _fmtVariants(fam, f)])));
FMT_FAMS.forEach(fam => _lazy(FMT_ORDER[fam], f => PROG_VAR[fam][f].map(v => v[0]), PROG_FMT[fam]));   // slot 0 = the format's ladder
// the most times a format may come in 13 weeks: its variants at the level with the fewest (the rotation is level-free)
const FMT_SLOTS = _lazy(FMT_FAMS, fam => Object.fromEntries(FMT_ORDER[fam].map(f => [f, Math.min(...PROG_VAR[fam][f].map(v => v.length))])));
// the cap at ladder step i: the variants there and one step below (the short version), so a level-stuck athlete gets the
// whole pool of their level
const _fmtCap = (fam, f, i) => { const R = fam[0] === 'R', V = (R ? RUN_VAR : PROG_VAR)[fam][f];
  return i == null ? (R ? RUN_SLOTS : FMT_SLOTS)[fam][f] : Math.min(V[i].length, V[Math.max(0, i - 1)].length); };
// Race demand of an event: punchy | climbs | tt | flatlong, or null (runs, multisport other than triathlon, other)
function _fmtRaceKind(e) {
  if (!e) return null;
  const s = e.sport, h = e.hours || 0, d = e.km > 0 && e.elev != null ? e.elev / e.km : null;   // climbing density, m per km
  if (s === 'tt' || s === 'triathlon') return 'tt';
  if (s === 'mtb') return 'punchy';
  if (s === 'road') return h >= 3 && d != null && d >= 15 ? 'climbs' : 'punchy';
  if (s === 'granfondo') return d == null || d >= 12 ? 'climbs' : 'flatlong';
  if (s === 'gravel') return d != null && d >= 15 && h >= 3 ? 'climbs' : h >= 4 && (d == null || d < 10) ? 'flatlong' : 'punchy';
  return null;
}
// 90-day bests (W) for 1, 5 and 20 min: coach.json `peaks` (Worker and Python export), power.json attached as c.power
// (web, tests), or the durability rows (5 and 20 min only)
function _fmtBests(c, today) {
  if (c.peaks && c.peaks.p300) return c.peaks;
  const from = _addDays(today, -89);
  const P = c.power && c.power.activities ? c.power : null;
  if (P) {
    const D = P.durations || [], A = P.activities.filter(a => a.date >= from && a.date <= today);
    const mx = d => { const i = D.indexOf(d); return i < 0 ? null : A.reduce((m, a) => (a.p && a.p[i] != null && a.p[i] > (m || 0) ? a.p[i] : m), null); };
    return { p60: mx(60), p300: mx(300), p1200: mx(1200) };
  }
  if (c.durab && Array.isArray(c.durab.rows)) {
    const R = c.durab.rows.filter(r => r[0] >= from && r[0] <= today), mx = i => R.reduce((m, r) => (r[i] != null && r[i] > (m || 0) ? r[i] : m), null);
    return { p60: null, p300: mx(2), p1200: mx(3) };
  }
  return null;
}
// The limiter: 5-min best / FTP and 1-min / 5-min best against a typical rider (midpoints of PW_TABLE: about 1.20 and
// 1.73). More than 5 % below on 5 min → vo2; more than 5 % above → thr (the fraction of it you hold is the limiter);
// 1 min more than 8 % below → ana; the largest gap wins. Only with a 20-min best of at least 95 % of FTP in the window
// (otherwise the bests are not all-out). Durability (fair or low) is a separate flag.
function _fmtLimiter(c, today) {
  const D = c._durab && c._durab.ready ? c._durab : null, ftp = c.ftp;
  const out = { key: null, dur: !!(D && D.level !== 'g'), r5: null, r1: null };
  const B = ftp ? _fmtBests(c, today) : null;
  if (!B || !B.p300 || !B.p1200 || B.p1200 < 0.95 * ftp) return out;
  const T = PW_TABLE[c.power_sex === 'f' ? 'f' : 'm'], mid = k => (T[k][0] + T[k][1]) / 2;
  out.r5 = +(B.p300 / ftp).toFixed(3); out.r1 = B.p60 ? +(B.p60 / B.p300).toFixed(3) : null;
  const d5 = out.r5 / (mid(300) / mid('ftp')) - 1, d1 = out.r1 != null ? out.r1 / (mid(60) / mid(300)) - 1 : 0;
  const cand = [['vo2', -d5 - 0.05], ['thr', d5 - 0.05], ['ana', -d1 - 0.08]].filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]);
  out.key = cand.length ? cand[0][0] : null;
  return out;
}
// The season context of a week: taper (an A race this week or within its taper), base / build / peak with the A race, or none
function _fmtCtx(c, mon) {
  const EV = c._events || [], sun = _addDays(mon, 6);
  if (EV.some(e => e.prio === 'A' && e.date >= mon && (e.date <= sun || _span(sun, e.date) <= _taperDays(e)))) return { key: 'taper', ev: null };
  const PH = EV.length ? _phase(EV, mon, 0) : null;
  return PH && ['base', 'build', 'peak'].includes(PH.key) ? { key: PH.key, ev: PH.ev } : { key: 'none', ev: null };
}
function _fmtWeights(fam, ctx, L) {
  const RN = fam[0] === 'R', PH = RN ? RFMT_PHASE : FMT_PHASE, RC = RN ? RFMT_RACE : FMT_RACE, LM = RN ? RFMT_LIM : FMT_LIM;   // B91: run tables
  const ph = (ctx.key === 'base' ? PH.base : PH.general)[fam];
  const rk = ctx.key === 'build' || ctx.key === 'peak' ? (RN ? _rfmtRaceKind : _fmtRaceKind)(ctx.ev) : null, ex = ctx.key === 'peak' ? 1 : 0.75;
  const R = rk ? RC[rk][fam] : null, M = L.key ? LM[L.key][fam] : null, Du = L.dur ? LM.dur[fam] : null;
  const w = {}, why = {};
  for (const f of (RN ? RFMT_ORDER : FMT_ORDER)[fam]) {
    const r = R ? Math.pow(R[f], ex) : 1, m1 = (M && M[f]) || 1, m2 = (Du && Du[f]) || 1;
    w[f] = ph[f] * r * m1 * m2;
    // the reason named: the limiter where it lifts this format (a strong 5-min power is named on threshold sessions only)
    const lim = m1 * m2 >= 1.3 && m1 * m2 >= r && (m1 >= m2 ? L.key !== 'thr' || fam !== 'VO2' : true);
    why[f] = lim ? (m1 >= m2 ? L.key : 'dur') : r >= 1.25 ? rk : ctx.key === 'base' && ph[f] >= 1.2 ? 'base' : 'rot';
  }
  return { w, why, rk };
}
// one week of the rotation (state st: credits, the last picks, the context); alt = the format for a second session that week.
// Never the format of last week; any four weeks in a row have at least three formats; the format of two weeks ago only
// when it leads clearly. A new context (phase or race) starts the credits afresh, so its weights apply from its first week.
function _fmtStep(st, fam, ctx, L, li) {
  const RN = fam[0] === 'R', F = (RN ? RFMT_ORDER : FMT_ORDER)[fam], C = (RN ? RFMT_CLASSIC : FMT_CLASSIC)[fam];
  // no repeat within 12 weeks: a format comes at most FMT_SLOTS[fam][f] times in 13 weeks; its n-th time takes variant
  // n mod (variants at the week's level), so two times within 12 weeks at one level are two different variants, and the
  // variants of neighbouring levels are not near-identical by construction
  const cnt = f => st.hist.filter(x => x === f).length, open = f => cnt(f) < _fmtCap(fam, f, li);
  const take = (f, why, x) => { const k = st.k[f] || 0; st.k[f] = k + 1; st.hist.push(f); if (st.hist.length > 12) st.hist.shift(); st.use[f] = st.n++;
    return { f, k, why, ...(x || {}) }; };
  const lru = () => F.reduce((b, f) => ((st.use[f] ?? -1) < (st.use[b] ?? -1) ? f : b), F[0]);
  const fin = r => { const a = F.filter(y => y !== r.f && open(y)).sort((x, y) => (st.use[x] ?? -1) - (st.use[y] ?? -1))[0] || r.f;
    return { ...r, alt: a, k2: st.k[a] || 0 }; };
  if (ctx.key === 'taper') {                                // taper and race weeks: the classic format while it is free
    if (open(C)) return fin(take(C, 'taper'));
    const o = F.filter(open); return fin(take(o.length ? o[0] : lru(), 'taper', { lru: true }));
  }
  const { w, why, rk } = _fmtWeights(fam, ctx, L), tot = F.reduce((a, f) => a + w[f], 0), cx = ctx.key + '|' + rk;
  if (st.cx !== cx) { F.forEach(f => { st.cr[f] = 0; }); st.cx = cx; }
  F.forEach(f => { st.cr[f] += w[f]; });
  const l3 = st.last.slice(-3), l1 = l3[l3.length - 1], l2 = l3[l3.length - 2], free = F.filter(open);
  let ok = free.filter(f => f !== l1 && new Set([...l3, f]).size >= Math.min(3, l3.length + 1));
  for (const cat of (RN ? RFMT_CAT : FMT_CAT)[fam]) {
    if (cat.reduce((a, f) => a + w[f], 0) / tot < 0.2 || l3.some(f => cat.includes(f))) continue;
    const x = ok.filter(f => cat.includes(f));
    if (x.length) { ok = x; break; }
  }
  const sc = f => st.cr[f] - (f === l2 ? 0.5 * tot : 0);
  const best = A => A.reduce((b, f) => (b == null || sc(f) > sc(b) + 1e-9 ? f : b), null);
  let f = best(ok.length ? ok : free.filter(x => x !== l1).length ? free.filter(x => x !== l1) : free), x = null;
  if (f == null) { f = lru(); x = { lru: true }; }
  st.cr[f] -= tot; st.last.push(f); if (st.last.length > 3) st.last.shift();
  return fin(take(f, why[f], x));
}
const _fmtMemo = new Map();
// The format of family `fam` in the week starting `mon`: { f, k (its count), alt, k2, why, lru? }. Memoised per family and inputs (c._fmtSig).
// li = the family's ladder step this week (level as of Monday): the replay runs with that step's caps, so the same
// week gives the same answer all week and a level-stuck athlete gets the full pool of their level
function _fmtWeek(c, fam, mon, li) {
  const RN = fam[0] === 'R', C = (RN ? RFMT_CLASSIC : FMT_CLASSIC)[fam], O = (RN ? RFMT_ORDER : FMT_ORDER)[fam];
  if (mon < FMT_EPOCH) return { f: C, k: 0, alt: C, k2: 0, why: 'rot' };
  const k = fam + '|' + li + '|' + (c._fmtSig || '');
  let M = _fmtMemo.get(k);
  if (!M) {
    if (_fmtMemo.size > 200) _fmtMemo.clear();
    M = { st: { cr: Object.fromEntries(O.map(f => [f, 0])), last: [], hist: [], use: {}, n: 0, k: {} }, next: FMT_EPOCH, by: {} };
    _fmtMemo.set(k, M);
  }
  const L = (RN ? c._rfmtLim : c._fmtLim) || { key: null, dur: false };
  while (M.next <= mon) { M.by[M.next] = _fmtStep(M.st, fam, _fmtCtx(c, M.next), L, li); M.next = _addDays(M.next, 7); }
  return M.by[mon] || { f: C, k: 0, alt: C, k2: 0, why: 'rot' };
}
// once per model: the limiter and the signature of everything the rotation reads
function _fmtSetup(c, today) {
  const L = _fmtLimiter(c, today);
  c._fmtLim = L;
  c._rfmtLim = _rfmtLimiter(c, today);                    // B91: the run limiter from best efforts
  c._fmtSig = JSON.stringify([L.key, L.dur, c._rfmtLim.key, (c._events || []).map(e => [e.id, e.date, e.prio, e.sport, e.hours, e.km, e.elev, e.tss, e.raceDistance || null])]);
}

function _sess(c, code, fEnd = 1, fLong = 1, short = false, venue = null) {
  // B85: run sessions (both mode: run codes; running mode: every slot but rest)
  if (code !== 'REST' && (_isRunCode(code) || (c._sport === 'running' && RUN_OF[(code.match(/^(END|LONG)\d+$/) || [0, code])[1]])))
    return _runSess(c, code, fEnd, fLong, short);
  const f = c.ftp, m = c.max_hr;
  const pw = (lo, hi) => `${Math.round(f * lo)}–${Math.round(f * hi)} W`;
  const hr = (lo, hi) => `${Math.round(m * lo)}–${Math.round(m * hi)} bpm`;
  const mm = code.match(/^(END|LONG)(\d+)$/);
  const OUT = venue === 'outdoor', IND = venue === 'indoor', wd = OUT ? VENUE.wide : 0;      // B82: outdoor targets are a little wider
  const pwv = (lo, hi) => pw(lo - wd, hi + wd);
  const base = mm ? mm[1] : code, n = mm ? +mm[2] : 0;
  // Key sessions (B76): the ladder step at this week's level per family (c._lvl, set by _coachPlan; without it the
  // pre-B76 steps). `short` takes the step below with a shorter warm-up and cool-down (same intensity, less work);
  // An amber day keeps the step (readiness cuts its main set instead). kf nudges the targets after "how did it feel" ratings.
  const kf = (c._kf && c._kf[base]) || 1;
  const lvOf = fam => Math.max(1, (c._lvl && c._lvl[fam] != null ? c._lvl[fam] : PROG_DEFAULT[fam]));
  const KW = { VO2: [15, 10], THR: [15, 10], SST: [15, 7], AN: [15, 10], GRV: [15, 10] };
  // Session formats (variety): VO2, THR, SST, AN and GRV take this week's format (c._fmt, set by _coachPlan; classic without it)
  const fmtOf = fam => (FMT_ORDER[fam] && c._fmt && FMT_ORDER[fam].includes(c._fmt[fam]) ? c._fmt[fam] : FMT_CLASSIC[fam]) || null;
  const ks = fam => {
    // AN and GRV build their variants only when the session is one of theirs (most athletes never get one): the others
    // read the classic step here, which no text of this session uses
    if ((fam === 'AN' || fam === 'GRV') && base !== fam) return { ...PROG_LADDER[fam][_progIdx(fam, lvOf(fam))], wu: KW[fam][0], cd: KW[fam][1] };
    // session variants: this week's slot of the format (no repeat within 12 weeks); the short version is the step below in the same slot
    const fm = fmtOf(fam), kk = Math.max(0, (c._fmtK && c._fmtK[fam]) || 0), vs = c._fmtVar && c._fmtVar[fam] != null ? c._fmtVar[fam] : null;
    // the variant: this format's count mod the variants at the level used (tests and previews may name one: c._fmtVar)
    const L = fm ? PROG_VAR[fam][fm].map(v => v[vs != null ? Math.min(vs, v.length - 1) : kk % v.length]) : PROG_LADDER[fam];
    const i0 = _progIdx(fam, lvOf(fam), null, L);
    const i = Math.max(0, i0 - (short ? 1 : 0));
    return { ...L[i], wu: short ? 10 : KW[fam][0], cd: short ? 5 : KW[fam][1] };
  };
  const KS = { VO2: ks('VO2'), THR: ks('THR'), SST: ks('SST'), AN: ks('AN'), GRV: ks('GRV') };
  const kdur = k => Math.round(k.wu + _kMainS(k) / 60 + k.cd);
  // the main set in words; at(lo, hi) = the target of the work part, over(lo, hi) = the harder part of a mixed rep
  const mainTxt = (k, at, over) => {
    const u = k.sub, rest = `${_secTxt(k.offS)} easy`;
    if (k.cad) return `${k.reps} × ${_secTxt(k.onS)} ${at(k.lo, k.hi)} at ${k.cad[0]}–${k.cad[1]} rpm, seated, with ${rest}`;
    if (k.blocks) {
      const B = k.blocks;
      if (k.bk === 'pyr') return `a pyramid of ${B.map(b => b.onS / 60).join('-')} min ${at(B[0].lo, B[0].hi)}, each rep followed by the same time easy`;
      if (k.bk === 'vdesc') { const n = B.findIndex((b, j) => j > 0 && b.onS > B[j - 1].onS), m = n > 0 ? n : B.length, x = B.slice(0, m);
        return `${B.length > m ? `${B.length / m} × ` : ''}${x.map(b => b.onS / 60).join('-')} min with rising targets: the first ${at(x[0].lo, x[0].hi)}, the last ${over(x[m - 1].lo, x[m - 1].hi)}, ${_secTxt(x[0].offS)} easy after each`; }
      if (k.bk === 'desc') return `${B.map(b => `${_secTxt(b.onS)} ${at(b.lo, b.hi)}`).join(', ').replace(/, ([^,]*)$/, ' and $1')}, ${_secTxt(B[0].offS)} easy after each`;
      if (k.bk === 'tprog') { const r = B.length / 3, a = B[0].onS;
        return `${r} × ${_secTxt(3 * a)} building up in thirds (${_secTxt(a)} ${at(B[0].lo, B[0].hi)}, ${_secTxt(a)} ${at(B[1].lo, B[1].hi)}, ${_secTxt(a)} ${at(B[2].lo, B[2].hi)}) with ${_secTxt(B[2].offS)} easy`; }
      if (k.bk === 'tv') return `${_secTxt(B[0].onS)} ${at(B[0].lo, B[0].hi)}, ${_secTxt(k.gapS)} easy, then ${B[1].reps} × ${_secTxt(B[1].onS)} ${over(B[1].lo, B[1].hi)} with ${_secTxt(B[1].offS)} easy`;
      if (k.bk === 'sfin') return B.length > 2 ? `${B.length / 2} × (${_secTxt(B[0].onS)} ${at(B[0].lo, B[0].hi)} straight into ${B[1].sub.n} × (30 s ${over(B[1].lo, B[1].hi)}, 30 s easy)) with ${_secTxt(B[1].offS)} easy`
        : `${_secTxt(B[0].onS)} ${at(B[0].lo, B[0].hi)} straight into ${B[1].sub.n} × (30 s ${over(B[1].lo, B[1].hi)}, 30 s easy), then ${_secTxt(B[1].offS)} easy`;
      if (k.bk === 'apyr') { const x = _round(B), t = x.reduce((a, b) => (b.onS > a.onS ? b : a), x[0]);
        return `${B.length > x.length ? `${B.length / x.length} × ` : ''}a ${x.map(b => b.onS).join('-')} s pyramid: the shortest ${at(x[0].lo, x[0].hi)}, the longest ${over(t.lo, t.hi)}, ${_secTxt(x[0].offS)} easy after each`; }
      if (k.bk === 'adesc') { const n = B.findIndex((b, j) => j > 0 && b.onS > B[j - 1].onS), m = n > 0 ? n : B.length, x = B.slice(0, m);
        return `${B.length > m ? `${B.length / m} × ` : ''}${x.map(b => b.onS).join('-')} s with rising targets: the first ${at(x[0].lo, x[0].hi)}, the last ${over(x[m - 1].lo, x[m - 1].hi)}, ${_secTxt(x[0].offS)} easy after each`; }
      if (k.bk === 'tv2') return `${B[0].reps} × ${_secTxt(B[0].onS)} ${at(B[0].lo, B[0].hi)} with ${_secTxt(B[0].offS)} easy, then ${B[1].reps} × ${_secTxt(B[1].onS)} ${over(B[1].lo, B[1].hi)} with ${_secTxt(B[1].offS)} easy`;
      return `${B[0].sub.n} × (30 s ${over(B[0].lo, B[0].hi)}, 30 s easy), ${_secTxt(k.gapS)} easy, then ${B[1].reps} × ${_secTxt(B[1].onS)} ${at(B[1].lo, B[1].hi)} with ${_secTxt(B[1].offS)} easy`;
    }
    if (!u) return `${k.reps} × ${_secTxt(k.onS)} ${at(k.lo, k.hi)} with ${rest}`;
    if (u.kind === '3030') return `${k.reps} sets of ${u.n} × (30 s ${at(k.lo, k.hi)}, 30 s easy) with ${rest} between sets`;
    if (u.kind === '4020') return `${k.reps} sets of ${u.n} × (40 s ${at(k.lo, k.hi)}, 20 s easy) with ${rest} between sets`;
    if (u.kind === 'gss' || u.kind === 'ans') return `${k.reps} sets of ${u.n} × (${u.aS} s ${at(k.lo, k.hi)}, ${u.bS} s easy) with ${rest} between sets`;
    if (u.kind === 'ahold') return `${k.reps} × ${_secTxt(k.onS)}: a ${u.aS} s attack ${over(u.aP - 0.08, u.aP + 0.10)}, then hold ${at(k.lo, k.hi)}, with ${rest}`;
    if (u.kind === '6060') return `${k.reps} sets of ${u.n} × (1 min ${at(k.lo, k.hi)}, 1 min easy) with ${rest} between sets`;
    if (u.kind === 'kick') return `${k.reps} × ${_secTxt(k.onS)} ${at(k.lo, k.hi)}, the last ${u.bS} s as a kick ${over(1.25, 1.35)}, with ${rest}`;
    if (u.kind === 'cc') return `${k.reps} × ${_secTxt(k.onS)} criss-cross (${u.n} × ${_secTxt(u.aS)} ${at(0.90, 0.94)}, ${_secTxt(u.bS)} ${over(1.01, 1.06)}) with ${rest}`;
    if (u.kind === 'sstu') return `${k.reps} × ${_secTxt(k.onS)} alternating ${_secTxt(u.aS)} ${at(0.83, 0.87)} and ${_secTxt(u.bS)} ${over(0.93, 0.97)}, with ${rest}`;
    if (u.kind === 'ttt') return `${k.reps} × ${_secTxt(k.onS)}: ${_secTxt(u.aS)} ${at(0.90, 0.94)}, then ${_secTxt(u.bS)} ${over(0.96, 1.02)}, with ${rest}`;
    if (u.kind === 'sstt') return `${k.reps} × ${_secTxt(k.onS)}: ${_secTxt(u.aS)} ${at(0.88, 0.92)}, then ${_secTxt(u.bS)} ${over(0.96, 1.00)}, with ${rest}`;
    // gravel sprints and surges; a single block reads without "1 ×"
    const rp = k.reps > 1 ? `${k.reps} × ` : '', rb = k.reps > 1 ? `${rest} between` : `then ${rest}`;
    if (u.kind === 'sprint') return `${rp}${_secTxt(k.onS)} ${at(k.lo, k.hi)} with a ${u.bS} s sprint ${over(u.bP - 0.10, u.bP + 0.10)} every ${_secTxt(u.aS + u.bS)}, ${rb}`;
    if (u.kind === 'tsurge') return `${rp}${_secTxt(k.onS)} ${at(k.lo, k.hi)} with a ${u.bS} s surge ${over(u.bP - 0.05, u.bP + 0.05)} every ${_secTxt(u.aS + u.bS)}, ${rb}`;
    if (u.kind === 'surge') return `${k.reps} × ${_secTxt(k.onS)} ${at(k.lo, k.hi)} with a ${u.bS} s surge ${over(1.15, 1.25)} every ${_secTxt(u.aS + u.bS)}, ${rest} between`;
    if (u.kind === '3015') return `${k.reps} sets of ${u.n} × (30 s ${at(k.lo, k.hi)}, 15 s easy) with ${rest} between sets`;
    if (u.kind === 'ou') return `${k.reps} × ${_secTxt(k.onS)} over-unders (${u.n} × ${_secTxt(u.aS)} ${at(0.93, 0.97)}, ${_secTxt(u.bS)} ${over(1.03, 1.07)}) with ${rest}`;
    if (u.kind === 'hs') return `${k.reps} × ${_secTxt(k.onS)} with a hard start: ${_secTxt(u.aS)} ${over(1.20, 1.30)}, then ${at(k.lo, k.hi)}, with ${rest}`;
    if (u.kind === 'prog') return `${k.reps} × ${_secTxt(k.onS)} building up: first half ${at(0.86, 0.90)}, second half ${over(0.92, 0.96)}, with ${rest}`;
    return `${k.reps} × ${_secTxt(k.onS)} ${at(k.lo, k.hi)} with a 15 s burst ${over(1.25, 1.40)} every ${_secTxt(u.aS + u.bS)}, ${rest} between`;
  };
  const W = (lo, hi) => `at ${pw(lo * kf - wd, hi * kf + wd)}`;
  // B82: outdoors the sets are efforts within a ride; the very short ones (under a minute) are timed by the clock on any rise or flat
  const shortSet = k => !!(k.sub && ['3030', '3015', '4020', '6060', 'sprint', 'gss', 'ans'].includes(k.sub.kind)) || k.onS < 60 || ['set', 'sfin', 'adesc', 'apyr'].includes(k.bk);
  const outTxt = (k, at, over) => {
    if (k.cad || k.sub || k.blocks || k.onS < 60) return mainTxt(k, at, over);
    return `${k.reps} efforts of ${_secTxt(k.onS)} ${at(k.lo, k.hi)}, each on a steady climb or flat road, with ${_secTxt(k.offS)} easy riding between`;
  };
  const vMain = (k, at, over) => OUT ? outTxt(k, at, over) : mainTxt(k, at, over);
  const vTail = k => IND ? 'Indoors: ERG mode holds the targets exactly; recoveries can be a little shorter if you feel good.'
    : OUT ? (shortSet(k) ? 'Outdoors: pick a flat or gently rolling stretch and time the efforts by the clock; power spikes are normal, recover by feel.'
             : 'Outdoors: a steady climb or a flat road; stay inside the range rather than chasing the exact number.') : '';
  const vJoin = (t, k) => [t, vTail(k)].filter(Boolean).join(' ');
  const kdesc = (k, tail) => `${k.wu} min warm-up, ${vMain(k, W, W)}, ${k.cd} min cool-down.${vJoin(tail, k) ? ' ' + vJoin(tail, k) : ''}`;
  const kP = x => +(x * kf).toFixed(3);
  const kSub = u => ({ n: u.n, aS: u.aS, aP: kP(u.aP), bS: u.bS, bP: kP(u.bP), kind: u.kind });
  const kst = k => {
    const o = { wu: k.wu, reps: k.reps, on: Math.max(1, Math.round(k.onS / 60)), off: Math.round(k.offS / 60), cd: k.cd,
                p: kP(k.p), lo: kP(k.lo), hi: kP(k.hi) };
    if (k.onS % 60 || k.offS % 60) { o.onS = k.onS; o.offS = k.offS; }       // seconds when not whole minutes (B76)
    if (k.sub) o.sub = kSub(k.sub);
    if (k.cad) o.cad = k.cad.slice();                                         // cadence target, rpm (B78)
    if (k.fmt) o.fmt = k.fmt;                                                 // session format (variety)
    if (k.blocks) {                                                           // mixed formats: the blocks in order
      o.blocks = k.blocks.map(b => ({ reps: b.reps, onS: b.onS, offS: b.offS, p: kP(b.p), lo: kP(b.lo), hi: kP(b.hi), ...(b.sub ? { sub: kSub(b.sub) } : {}) }));
      o.gapS = k.gapS;
    }
    return o;
  };
  // per format: name, IF, why tail; VO2 short-short formats are by feel on heart rate
  const fk = k => k.bk === 'pyr' ? 'pyr' : k.fmt;
  const fName = (fam, k) => fam === 'THR' && k.fmt === 'desc' ? `Threshold ${k.blocks.map(b => b.onS / 60).join('-')}` : FMT_NAME[fam][fk(k)];
  const ssV = FMT_SHORTSHORT.includes(KS.VO2.fmt);
  // gravel: the format, its name (surge sets carry their ratio), surge formats are by feel on heart rate
  const gf = k => k.fmt || '3030', gSurge = k => gf(k) === '3030' || gf(k) === 'ss';
  const gName = k => gf(k) === 'ss' ? `Gravel surges ${k.sub.aS}/${k.sub.bS}` : FMT_NAME.GRV[gf(k)];
  const lib = {
    REST: { name: 'Rest day', zone: 'Off', zi: -1, dur: 0, ifv: 0,
            desc: 'No training (commuting is fine). Sleep, eat well, a little mobility.' },
    REC:  { name: 'Recovery spin', zone: 'Z1', zi: 0, dur: 40, ifv: 0.50, pw: `< ${Math.round(f * 0.55)} W`, hr: `< ${Math.round(m * 0.60)} bpm`,
            desc: 'Very easy, 90+ rpm. Optional: skip it if legs are heavy.' },
    END:  { name: 'Endurance', zone: 'Z2', zi: 1, dur: n || 75, ifv: 0.68, pw: pw(0.62, 0.75), hr: hr(0.60, 0.70),
            desc: 'Steady Z2 at 85–95 rpm. No surges; ease off on climbs instead of pushing into tempo.' },
    LONG: { name: 'Long endurance ride', zone: 'Z2', zi: 1, dur: n || 180, ifv: 0.68, pw: pw(0.62, 0.75), hr: hr(0.60, 0.70),
            desc: 'Outdoors if possible. Steady Z2, climbs at most low tempo. Eat 60–80 g carbs per hour from the start.' },
    OPEN: { name: 'Endurance + openers', zone: 'Z2 · Z5', zi: 1, dur: 50, ifv: 0.66, pw: pw(0.62, 0.75), hr: hr(0.60, 0.70),
            desc: `45 min Z2 with 3 × 1 min at ${pw(1.10, 1.20)}, 3 min easy between. Keeps you sharp without adding fatigue.` },
    PRE:  { name: 'Pre-race opener', zone: 'Z2 · Z5', zi: 1, dur: 40, ifv: 0.65, pw: pw(0.62, 0.75), hr: hr(0.60, 0.70),
            desc: `30–40 min easy with 4 × 1 min building to race effort (up to ${pw(1.05, 1.15)}) and 2 × 10 s sprints, 2–3 min easy between. Legs should feel snappy, not tired.` },
    VO2:  { name: fName('VO2', KS.VO2), zone: 'Z5', zi: 4, dur: kdur(KS.VO2), ifv: FMT_IF.VO2[fk(KS.VO2)], pw: pwv(KS.VO2.lo * kf, KS.VO2.hi * kf),
            hr: `> ${Math.round(m * 0.88)} bpm late in each rep`, struct: kst(KS.VO2),
            desc: kdesc(KS.VO2, FMT_TAIL.VO2[fk(KS.VO2)]) },
    THR:  { name: fName('THR', KS.THR), zone: 'Z4', zi: 3, dur: kdur(KS.THR), ifv: FMT_IF.THR[fk(KS.THR)], pw: pwv(KS.THR.lo * kf, KS.THR.hi * kf), hr: hr(0.83, 0.90),
            struct: kst(KS.THR), desc: kdesc(KS.THR, FMT_TAIL.THR[fk(KS.THR)]) },
    SST:  { name: fName('SST', KS.SST), zone: 'Z3–Z4', zi: 2, dur: kdur(KS.SST), ifv: 0.84, pw: pwv(KS.SST.lo * kf, KS.SST.hi * kf), hr: hr(0.80, 0.87),
            struct: kst(KS.SST), desc: kdesc(KS.SST, FMT_TAIL.SST[fk(KS.SST)]) },
    AN:   { name: FMT_NAME.AN[KS.AN.fmt] || FMT_NAME.AN.reps, zone: 'Z6', zi: 4, dur: kdur(KS.AN), ifv: FMT_IF.AN[KS.AN.fmt] || 0.80, pw: pwv(KS.AN.lo * kf, KS.AN.hi * kf),
            hr: 'by feel: heart rate lags on efforts this short', struct: kst(KS.AN),
            desc: kdesc(KS.AN, FMT_TAIL.AN[KS.AN.fmt] || FMT_TAIL.AN.reps) },
    GRV:  { name: gName(KS.GRV), zone: gSurge(KS.GRV) ? 'Z5 · Z2' : gf(KS.GRV) === 'torque' ? 'Z3–Z4' : gf(KS.GRV) === 'sfin' ? 'Z3–Z4 · Z5' : 'Z3–Z4 · Z6', zi: 3, dur: kdur(KS.GRV),
            ifv: FMT_IF.GRV[gf(KS.GRV)], pw: pwv(KS.GRV.lo * kf, KS.GRV.hi * kf), hr: hr(0.80, 0.88), struct: kst(KS.GRV),
            ...(KS.GRV.cad ? { cadence: `${KS.GRV.cad[0]}–${KS.GRV.cad[1]} rpm` } : {}),
            desc: kdesc(KS.GRV, FMT_TAIL.GRV[gf(KS.GRV)]) },
  };
  if (c._hr) {
    // HR mode: targets in bpm from threshold HR, effort by feel. `struct` keeps its %FTP values:
    // a .zwo file is relative to the FTP set in Zwift, so it still works on a smart trainer.
    const L = _lthr(c), b = x => Math.round(L * x), hb = (lo, hi) => `${b(lo)}–${b(hi)} bpm`;
    const kh = (k, lo, hi) => ({ ...kst(k), hrLo: lo ? b(lo) : null, hrHi: hi ? b(hi) : null });
    const kd = (k, what, tail, at, over) => `${k.wu} min warm-up, ${vMain(k, at || (() => what), over || (() => 'a little harder (RPE 8)'))}, ` +
                                  `${k.cd} min cool-down. ${vJoin(tail, k)}`;
    // session formats: heart-rate texts per format (short-short VO2 by feel; mixed-intensity THR / SST by bands)
    const tl = (fam, k) => FMT_TAIL[fam][fk(k)];
    const vf = KS.VO2, vk = fk(vf), tf = KS.THR, tk = fk(tf), sf = KS.SST, sk = fk(sf);
    const thrBand = (lo, hi) => { const x = (lo + hi) / 2; return x < 0.965 ? `at ${hb(0.93, 0.97)} (RPE 6–7)` : x < 1.005 ? `at ${hb(0.95, 0.99)} (RPE 7)` : `at ${hb(0.97, 1.01)} (RPE 7–8)`; };
    const H_VO2 = ssV ? { hr: 'by feel (RPE 8–9 on the efforts)', struct: kh(vf, null, null),
                          desc: kd(vf, 'hard (RPE 8–9)', `Go by feel: heart rate can't follow efforts this short; it climbs over each set. ${tl('VO2', vf)}`) }
      : vk === 'hs' ? { hr: `> ${L} bpm by the end of each rep`, struct: kh(vf, 1.0, null),
                        desc: kd(vf, null, `Heart rate lags behind the effort: it should pass ${L} bpm by the end of each rep. ${tl('VO2', vf)}`, () => 'hard (RPE 8)', () => 'very hard (RPE 9)') }
      : vk === 'tv' ? { hr: `${hb(0.95, 1.00)}, then > ${L} bpm`, struct: kh(vf, 0.95, null),
                        desc: kd(vf, null, `The VO2max reps are by feel at first; heart rate should pass ${L} bpm by the end of each. ${tl('VO2', vf)}`,
                                 () => `at ${hb(0.95, 1.00)} (RPE 7)`, () => 'hard (RPE 8–9)') }
      : vk === 'kick' ? { hr: `> ${L} bpm by the end of each rep`, struct: kh(vf, 1.0, null),
                          desc: kd(vf, 'hard (RPE 8)', `Heart rate lags behind the effort: it should pass ${L} bpm by the end of each rep. ${tl('VO2', vf)}`, null, () => 'all out (RPE 10)') }
      : vk === 'vdesc' ? { hr: `> ${L} bpm by the end of the longer reps`, struct: kh(vf, 1.0, null),
                           desc: kd(vf, null, `Heart rate lags behind the effort: go by feel on the short reps; it should pass ${L} bpm by the end of the longer ones. ${tl('VO2', vf)}`,
                                    () => 'hard (RPE 8)', () => 'very hard (RPE 9)') }
      : vk === 'mix' || vk === 'pyr' ? { hr: `> ${L} bpm by the end of the longer reps`, struct: kh(vf, 1.0, null),
                        desc: kd(vf, 'hard (RPE 8–9)', `Heart rate lags behind the effort: go by feel on the short reps; it should pass ${L} bpm by the end of the longer ones. ${tl('VO2', vf)}`, null, () => 'hard (RPE 8–9)') }
      : null;
    const H_THR = tk === 'desc' ? { hr: hb(0.93, 1.01), struct: kh(tf, 0.93, 1.01),
                                    desc: kd(tf, null, `Build into each block over its first 2–3 min. ${tl('THR', tf)}`, thrBand) }
      : tk === 'surge' ? { hr: hb(0.95, 1.00), struct: kh(tf, 0.95, 1.00),
                           desc: kd(tf, null, `Heart rate barely moves on a 30 s surge: hold the range in between. ${tl('THR', tf)}`, () => `at ${hb(0.95, 1.00)} (RPE 7, comfortably hard)`, () => 'hard (RPE 8–9)') }
      : tk === 'sup' ? { hr: hb(0.97, 1.02), struct: kh(tf, 0.97, 1.02),
                         desc: kd(tf, `at ${hb(0.97, 1.02)} (RPE 7–8)`, `Heart rate climbs through each rep: reach the range by its second half. ${tl('THR', tf)}`) }
      : tk === 'tprog' || tk === 'tv2' ? { hr: hb(0.93, 1.01), struct: kh(tf, 0.93, 1.01),
                        desc: kd(tf, null, `Build into each block over its first 2–3 min. ${tl('THR', tf)}`, thrBand, () => 'hard (RPE 8–9)') }
      : tk === 'cc' || tk === 'ttt' ? { hr: hb(0.90, 1.00), struct: kh(tf, 0.90, 1.00),
                        desc: kd(tf, null, `Heart rate follows the changes slowly: keep it in the range overall. ${tl('THR', tf)}`,
                                 () => `at ${hb(0.90, 0.95)} (RPE 6)`, () => `at ${hb(0.95, 1.00)} (RPE 7–8)`) }
      : tk === 'ou' ? { hr: hb(0.95, 1.00), struct: kh(tf, 0.95, 1.00),
                        desc: kd(tf, `at ${hb(0.95, 1.00)} (RPE 7, comfortably hard)`, `Build into the range over the first 2–3 min of each rep instead of starting hard. ${tl('THR', tf)}`) }
      : null;
    const H_SST = sk === 'prog' ? { hr: hb(0.89, 0.96), struct: kh(sf, 0.89, 0.96),
                                    desc: kd(sf, null, `Let heart rate settle into the range over the first few minutes. ${tl('SST', sf)}`, () => `at ${hb(0.89, 0.93)} (RPE 5–6)`, () => `at ${hb(0.92, 0.96)} (RPE 6–7)`) }
      : sk === 'sstu' || sk === 'sstt' ? { hr: hb(0.87, 0.97), struct: kh(sf, 0.87, 0.97),
                        desc: kd(sf, null, `Let heart rate settle into the range over the first few minutes. ${tl('SST', sf)}`,
                                 () => `at ${hb(0.87, 0.92)} (RPE 5–6)`, () => `at ${hb(0.92, 0.97)} (RPE 6–7)`) }
      : sk === 'cad' ? { hr: hb(0.90, 0.95), struct: kh(sf, 0.90, 0.95), desc: kd(sf, `at ${hb(0.90, 0.95)} (RPE 6)`, tl('SST', sf)) }
      : sk === 'burst' ? { hr: hb(0.90, 0.95), struct: kh(sf, 0.90, 0.95),
                           desc: kd(sf, `at ${hb(0.90, 0.95)} (RPE 6)`, `Let heart rate settle into the range over the first few minutes. ${tl('SST', sf)}`) }
      : null;
    const H = {
      REC:  { hr: `< ${b(0.81)} bpm`, desc: 'Very easy (RPE 1–2), 90+ rpm. Optional: skip it if legs are heavy.' },
      END:  { hr: hb(0.81, 0.89), desc: `Steady Z2 at 85–95 rpm, conversational (RPE 3–4). Keep heart rate below ${b(0.89)} bpm; ease off on climbs instead of pushing into tempo.` },
      LONG: { hr: hb(0.81, 0.89), desc: `Outdoors if possible. Steady Z2 (RPE 3–4): heart rate below ${b(0.89)} bpm, also on climbs; it drifts up late in the ride, so ease off rather than let it creep. Eat 60–80 g carbs per hour from the start.` },
      OPEN: { hr: hb(0.81, 0.89), desc: `45 min Z2 with 3 × 1 min hard (RPE 8), 3 min easy between. Go by feel: heart rate can't catch up in 1 min. Keeps you sharp without adding fatigue.` },
      PRE:  { hr: hb(0.81, 0.89), desc: `30–40 min easy with 4 × 1 min building to race effort (RPE 7–8) and 2 × 10 s sprints, 2–3 min easy between. Go by feel, not heart rate. Legs should feel snappy, not tired.` },
      VO2:  H_VO2 || { hr: `> ${L} bpm by the end of each rep`, struct: kh(KS.VO2, 1.0, null),
              desc: kd(KS.VO2, 'hard (RPE 8–9, the hardest effort you can repeat for every rep)',
                       `Heart rate lags behind the effort: it should pass ${L} bpm by the end of each rep, not at the start. Last rep should match the first.`) },
      THR:  H_THR || { hr: hb(0.95, 1.00), struct: kh(KS.THR, 0.95, 1.00),
              desc: kd(KS.THR, `at ${hb(0.95, 1.00)} (RPE 7, comfortably hard)`, 'Build into the range over the first 2–3 min of each rep instead of starting hard. Smooth, seated, 85–95 rpm.') },
      SST:  H_SST || { hr: hb(0.90, 0.95), struct: kh(KS.SST, 0.90, 0.95),
              desc: kd(KS.SST, `at ${hb(0.90, 0.95)} (RPE 6)`, 'Let heart rate settle into the range over the first few minutes.') },
      AN:   KS.AN.fmt === 'hold'
        ? { hr: `${hb(0.97, 1.02)} on the hold`, struct: kh(KS.AN, 0.97, 1.02),
            desc: kd(KS.AN, null, `Go by feel on the attack; heart rate catches up during the hold. ${FMT_TAIL.AN.hold}`, () => `at ${hb(0.97, 1.02)} (RPE 7–8)`, () => 'very hard (RPE 9)') }
        : { hr: 'by feel (RPE 9)', struct: kh(KS.AN, null, null),
            desc: kd(KS.AN, 'very hard (RPE 9)', `Go by feel: heart rate can't catch up in efforts this short. ${KS.AN.fmt === 'reps' || !KS.AN.fmt ? 'Recover fully; every rep as strong as the first.' : FMT_TAIL.AN[KS.AN.fmt]}`,
                     null, () => 'all out (RPE 10)') },
      GRV:  gSurge(KS.GRV)
        ? { hr: 'by feel (RPE 8 on the surges)', struct: kh(KS.GRV, null, null),
            desc: kd(KS.GRV, 'hard (RPE 8)', `Go by feel: heart rate can't follow ${KS.GRV.sub.aS} s efforts. ${FMT_TAIL.GRV[gf(KS.GRV)]}`) }
        : { hr: hb(0.89, 0.95), struct: kh(KS.GRV, 0.89, 0.95),
            desc: kd(KS.GRV, `at ${hb(0.89, 0.95)} (RPE 6–7)`, FMT_TAIL.GRV[gf(KS.GRV)], null, gf(KS.GRV) === 'sfin' ? () => 'hard (RPE 8)' : null) },
    };
    for (const k in H) lib[k] = { ...lib[k], pw: null, ...H[k] };
  } else {
    // Power mode: watts unchanged; HR as a check in the same LTHR zones as HR mode
    // (Z1 < 81 %, Z2 81–89 %, Z3 89–95 %, Z4 95–100 %, Z5 > 100 % of threshold HR).
    const L = _lthr(c), b = x => Math.round(L * x), hb = (lo, hi) => `${b(lo)}–${b(hi)} bpm`;
    const PH = { REC: `< ${b(0.81)} bpm`, END: hb(0.81, 0.89), LONG: hb(0.81, 0.89), OPEN: hb(0.81, 0.89), PRE: hb(0.81, 0.89),
                 VO2: ssV ? 'by feel: it lags on short efforts' : `> ${L} bpm late in each rep`, THR: KS.THR.fmt === 'sup' ? hb(0.97, 1.02) : hb(0.95, 1.00), SST: hb(0.90, 0.95), AN: 'by feel: it lags on short efforts',
                 GRV: gSurge(KS.GRV) ? `by feel: it lags on ${KS.GRV.sub.aS} s efforts` : hb(0.89, 0.95) };
    for (const k in PH) lib[k] = { ...lib[k], hr: PH[k] };
  }
  if (base === 'THR' && c._ftpTest) {
    // 20-min FTP test (B09): replaces the threshold session when the FTP estimate is uncertain
    lib.THR = { name: 'FTP test (20 min)', zone: 'Test', zi: 4, dur: 60, ifv: 0.88, test: true, hr: null,
                pw: `start near ${Math.round(f * 0.98)} W, then as even as you can`,
                struct: { wu: 30, reps: 1, on: 20, off: 0, cd: 10, p: 1.0 },
                desc: '20 min easy warm-up with 3 × 1 min fast pedalling, 10 min easy, then 20 min as hard as you can hold evenly: ' +
                      'start steady, empty the tank in the last 5 min. 10 min cool-down. Your new FTP is 95% of the 20-minute average power. ' +
                      'On a smart trainer a ramp test works too (FTP = 75% of your best minute); do either one fresh, after an easy day.' };
  }
  const s = { ...lib[base], code, base, key: _KEYC.includes(base) };
  if (s.key && short && !s.test) { s.short = true; s.name = s.name + ' (short)'; }
  if (s.key && !s.test) { s.level = KS[base].lv; s.levelText = `${PROG_NAME[base]} level ${_progLvTxt(s.level)}`; }
  // session format (variety): id, short label and, inside the plan, why this week has it
  if (s.key && !s.test && FMT_ORDER[base]) {
    const k = KS[base], lb = FMT_LABEL[base][k.bk === 'pyr' ? 'pyr' : k.fmt], w = c._fmtWhy && c._fmtWhy[base];
    s.format = { id: k.fmt, label: lb, why: w ? `${lb}: ${FMT_WHY[w]}.` : null, variant: PROG_VAR[base][k.fmt][_progIdx(base, k.lv, null, PROG_FMT[base][k.fmt])].findIndex(v => _kSig(v) === _kSig(k)) };
  }
  if (base === 'END') s.dur = Math.min(120, Math.max(45, Math.round(s.dur * fEnd / 15) * 15));
  if (base === 'LONG') {
    s.dur = Math.max(90, Math.round(s.dur * fLong / 30) * 30);
    if (IND && s.dur > VENUE.longMax) {          // B82: a long ride on the trainer is capped
      s.venueNote = `Capped at ${_fmtH(VENUE.longMax * 60)} indoors (planned ${_fmtH(s.dur * 60)}): longer than that is hard on a trainer. Ride the rest outdoors on another day if you can.`;
      s.dur = VENUE.longMax;
    }
    s.desc = s.desc.replace(/^Outdoors if possible\. /, IND ? 'Indoors: fan on, bottles within reach, change position now and then. ' : 'Outdoors. ');
    // B76: the long-ride step that fits the planned duration; its late efforts unless a race focus sets them
    const st = PROG_LADDER.LONG[_progIdx('LONG', lvOf('LONG'), s.dur + 30)];
    s.level = st.lv; s.levelText = `Long ride level ${_progLvTxt(st.lv)}`;
    // B78: a long gravel race (or any event of 4 h or more) sets the late efforts from the race length instead
    const R = c._lateRace && s.dur >= 150 ? c._lateRace : null;
    const t = R ? { reps: R.reps, on: R.on, off: 5, kind: 'sst', p: 0.90, lo: 0.88, hi: 0.93 } : st.late;
    if (R) s.lateRace = true;
    if (t && (R || !c._noLate)) {
      s.late = { reps: t.reps, on: t.on, off: t.off, p: t.p, lo: t.lo, hi: t.hi, kind: t.kind };
      const L = _lthr(c), rng = c._hr ? `${Math.round(L * (t.kind === 'tempo' ? 0.89 : 0.90))}–${Math.round(L * 0.95)} bpm` : pw(t.lo, t.hi);
      s.desc += ` In the last hour: ${t.reps} × ${t.on} min at ${t.kind === 'tempo' ? 'tempo' : 'sweet spot'} (${rng}), ${t.off} min easy between.`;
    }
  }
  if (s.levelText) s.desc += ` ${s.levelText}.`;
  if (s.venueNote) s.desc += ` ${s.venueNote}`;
  if (venue && base !== 'REST') s.venue = venue;           // B82
  s.tss = Math.round(s.dur / 60 * s.ifv * s.ifv * 100);
  return s;
}

// A session cut to the minutes available. Key sessions keep their intensity with fewer reps;
// below that they become an easy ride or rest. capNote says what changed and why.
function _fit(c, s, cap, fEnd, fLong) {
  if (cap == null || !s || !s.dur || s.dur <= cap) return s;
  const tss = (dur, ifv) => Math.round(dur / 60 * ifv * ifv * 100);
  if (s.key) {
    const sh = _sess(c, s.base, fEnd, fLong, true, s.venue || null);
    if (sh.dur <= cap) return { ...sh, capNote: `Short version to fit your ${cap} min: same intensity, fewer reps.` };
    if (cap >= 30) {
      const e = _sess(c, s.sport === 'run' ? 'ENDR' : 'END', 1, 1, false, s.venue || null), dur = Math.floor(cap / 5) * 5;
      return { ...e, dur, tss: tss(dur, e.ifv), capNote: `Only ${cap} min: too short for the ${_lc(s.name)}, so steady Z2 instead.` };
    }
    return { ..._sess(c, 'REST'), capNote: `Only ${cap} min today: rest, or use the time for core work.` };
  }
  if (cap >= 30 || (s.base === 'REC' && cap >= 20)) {
    const dur = Math.floor(cap / 5) * 5;
    if (s.lateRace && dur < 150) {                         // B78: race late efforts need a long ride around them
      const { late, lateRace, ...r } = s;
      return { ...r, desc: _sess({ ...c, _lateRace: null, _noLate: true }, s.code, fEnd, fLong, false, s.venue || null).desc, dur, tss: tss(dur, s.ifv),
               capNote: `Cut to ${dur} min to fit your time, so no late efforts today.` };
    }
    return { ...s, dur, tss: tss(dur, s.ifv), capNote: `Cut to ${dur} min to fit your time.` };
  }
  return { ..._sess(c, 'REST'), capNote: `Only ${cap} min today: skip the ride.` };
}

// ── Planned vs done: compliance scoring (B07) ─────────────────────────────────
// Every training ride of the last COMP_DAYS days is matched to the session the coach planned for it and
// scored. "Planned" means what the plan said on that morning: the engine re-runs the plan for each of those
// days with only the data known then (model(c', day)), so the targets are the ones you saw, including the
// reactions below. Matching: the planned session of the day; a key session you moved by one day (yesterday's
// unclaimed key session, or tomorrow's) when the ride shows that work. Rides on rest days, races, openers,
// tests and runs are not scored (nothing was planned that could be missed).
// c.activities[].ps (export, power rides of the last 15 days): the 1 Hz watts stream as 30 s averages (whole
// watts, half up). Without it the ride is scored from its summary (IF, zones, average HR); heart rate only
// has an average (the export has no HR stream), so "time in zone" is the average against the zone.
// Result: {status completed | partly | tooeasy | missed | toohard, score 0–100, line, method power | summary | hr | time}.
//  - Key session with a stream: work intervals = runs of samples >= 88% of the target power (gaps up to
//    60 s tolerated) lasting >= 65% of the planned minutes; a longer run counts as several reps. Per
//    interval: duration share, average % of target. Score = 75% interval quality (97% of target = full,
//    80% = none, times the duration share) + 25% time inside the target range (lo-3% … hi+5%).
//    completed = all reps (each >= 85% of its duration) and score >= 85, missed = no interval found, else partly.
//  - Endurance / long / recovery: duration vs plan and intensity cap (Z2 = 75% FTP, recovery 55% FTP, +5%
//    tolerance): too hard when > 20% of the ride (30% for long rides: climbs) is above the cap.
const COMP_DAYS = 10;
const COMP_RES = 30;
const COMP_LABEL = { completed: 'Completed', partly: 'Partly done', missed: 'Missed', toohard: 'Too hard', tooeasy: 'Too easy' };
// B89 swap: in 'both' mode the other sport's activity on a planned day (no activity of the planned sport that day) is scored by duration
// against the planned session: an easy day counts as done (85% of the minutes), a key session is partly done at best (score <= 60,
// the key work was not done). The record has code 'SWAP' and key false: no level (ride or run) and no reaction reads it.
const COMP_SWAP = { run: 'Run instead of the planned ride', bike: 'Ride instead of the planned run' };
const COMP_LEVEL = { completed: 'g', partly: 'a', missed: 'r', toohard: 'r', tooeasy: 'a' };
// 'missed' = nothing was ridden; 'tooeasy' = a key session was ridden but without the work (UX 2: never call a ride "missed")
const _noWork = st => st === 'missed' || st === 'tooeasy';
// minutes against the plan: over the plan it reads "82 min (planned 65)", never "82 of 65 min"
const _minTxt = (mn, plan) => mn > plan ? `${mn} min (planned ${plan})` : `${mn} of ${plan} min`;
const COMP_EASY = { END: 0.75, LONG: 0.75, REC: 0.55 };
const _isBike = a => /Ride/.test(a.sport_type || '');
const _cl = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const _p100 = x => Math.round(x * 100) + '%';
const _compMean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;

function _compIntervals(w, st, ftp) {
  const R = COMP_RES, mid = st.p * ftp, lo = st.lo * ftp, hi = st.hi * ftp;
  const T = 0.88 * mid, onN = st.on * 60 / R, gapN = Math.round(60 / R);
  const up = w.map(v => v >= T);
  for (let i = 0; i < up.length;) {                        // short drops inside an effort do not end it
    if (up[i]) { i++; continue; }
    let j = i; while (j < up.length && !up[j]) j++;
    if (i > 0 && j < up.length && j - i <= gapN) for (let k = i; k < j; k++) up[k] = true;
    i = j;
  }
  const runs = [];
  for (let i = 0; i < up.length;) {
    if (!up[i]) { i++; continue; }
    let j = i; while (j < up.length && up[j]) j++;
    if (j - i >= 0.65 * onN) runs.push([i, j]);
    i = j;
  }
  const wins = [];
  for (const [s, e] of runs) {
    const k = Math.max(1, Math.floor((e - s) / onN + 0.35));
    for (let m = 0; m < k; m++) wins.push(m === 0 && k === 1 ? [s, e] : [s + Math.round((e - s) * m / k), s + Math.round((e - s) * (m + 1) / k)]);
  }
  const ivs = [];
  for (const [s, e] of wins) {
    const len = Math.min(e - s, onN), seg = w.slice(s, s + Math.round(len));
    const work = seg.filter(v => v >= T);
    const level = work.length ? _compMean(work) / mid : 0;
    const win = w.slice(s, s + Math.round(onN));
    ivs.push({ at: s * R, dur: Math.min(1, work.length / onN), level,
               inRange: win.filter(v => v >= lo * 0.97 && v <= hi * 1.05).length });
  }
  return ivs;
}

function _compKey(cx, s, a) {
  const st = s.struct, ftp = cx.ftp;
  // session formats: a mixed session is scored block by block, in order, each block from where the one before ended
  let ivs, reps, wMin;
  if (st.blocks) {
    ivs = []; reps = 0; wMin = 0; let at = 0;
    for (const b of st.blocks) {
      const on = b.onS / 60, f = _compIntervals(a.ps.slice(at), b, ftp).slice(0, b.reps);
      f.forEach(v => { ivs.push({ ...v, at: v.at + at * COMP_RES, on }); });
      if (f.length) at += Math.round(f[f.length - 1].at / COMP_RES + b.onS / COMP_RES);
      reps += b.reps; wMin += b.reps * on;
    }
  } else {
    reps = st.reps; wMin = reps * st.on;
    ivs = _compIntervals(a.ps, st, ftp).slice(0, reps).map(v => ({ ...v, on: st.on }));
  }
  const done = ivs.length, on = st.blocks ? st.blocks[0].onS / 60 : st.on;
  const q = ivs.map(v => v.dur * _cl((v.level - 0.80) / 0.17, 0, 1));
  const inShare = _cl(ivs.reduce((x, v) => x + v.inRange, 0) / (wMin * 60 / COMP_RES), 0, 1);
  const score = Math.round(100 * (0.75 * q.reduce((x, y) => x + y, 0) / reps + 0.25 * inShare));
  const status = done === 0 ? 'tooeasy' : done >= reps && score >= 85 && ivs.every(v => v.dur >= 0.85) ? 'completed' : 'partly';
  const inMin = Math.round(inShare * wMin), lv = ivs.map(v => v.level);
  let line, short;
  if (!done) { line = `No sustained effort at target found (looked for ${_secTxt(Math.round(on * 60))} at about ${Math.round((st.blocks ? st.blocks[0].p : st.p) * ftp)} W).`; short = 'No effort at target power found'; }
  else {
    const head = `${done} of ${reps} interval${reps === 1 ? '' : 's'}`;
    const last = ivs[done - 1], others = lv.slice(0, -1), om = _compMean(others);
    if (done >= 2 && (last.dur < 0.85 || last.level < om - 0.04)) {
      line = `${head}, ${others.length} at ${_p100(om)} of target; the last ${last.dur < 0.85
        ? `was cut short after ${Math.max(1, Math.round(last.dur * last.on))} of ${last.on} min` : `faded to ${_p100(last.level)}`}.`;
      short = `${head}, last one ${last.dur < 0.85 ? 'cut short' : 'faded'}`;
    } else { line = `${head} at ${_p100(_compMean(lv))} of target.`; short = `${head} at ${_p100(_compMean(lv))} of target`; }
    line += ` ${inMin} of ${wMin} min in the target range.`;
  }
  return { status, score, line, short, method: 'power', intervals: { planned: reps, done, pct: lv.map(x => Math.round(x * 100)),
           inRangeMin: inMin, plannedMin: wMin } };
}

function _compEasy(cx, s, a) {
  const plan = s.minutes || 60, mins = a.mt / 60, dur = Math.min(1, mins / plan), cap = COMP_EASY[s.code];
  const long = s.code === 'LONG', mn = Math.round(mins);
  let over = null, method = 'time', why = null, whyShort = null, intensity = '';
  if (a.ps && cx.ftp) {
    const lim = (cap + 0.05) * cx.ftp;
    over = a.ps.filter(v => v > lim).length / a.ps.length; method = 'power';
    if (over > (long ? 0.30 : 0.20)) { why = `${_p100(over)} of the ride was above ${Math.round(lim)} W, over the easy cap of ${Math.round(cap * cx.ftp)} W`; whyShort = `${_p100(over)} of the ride over ${Math.round(lim)} W`; }
    else intensity = `${_p100(over)} above ${Math.round(lim)} W`;
  } else if (a.if != null) {
    over = _cl((a.if - (cap + 0.05)) / 0.2, 0, 1); method = 'summary';
    const lim = s.code === 'REC' ? 0.66 : 0.80;
    if (a.if >= lim) { why = `the intensity factor was ${a.if.toFixed(2)} while easy rides stay below ${lim.toFixed(2)}`; whyShort = `IF ${a.if.toFixed(2)} · easy rides stay under ${lim.toFixed(2)}`; }
    else intensity = `IF ${a.if.toFixed(2)}`;
  } else if (a.hr) {
    const L = cx._L, lim = Math.round(L * (s.code === 'REC' ? 0.81 : 0.89)) + (s.code === 'REC' ? 2 : 0);
    over = _cl((a.hr - lim) / 15, 0, 1); method = 'hr';
    if (a.hr > lim) { why = `the average heart rate was ${Math.round(a.hr)} bpm while easy rides stay below ${lim} bpm`; whyShort = `Average HR ${Math.round(a.hr)} · easy rides stay under ${lim}`; }
    else intensity = `average heart rate ${Math.round(a.hr)} bpm`;
  }
  const score = Math.round(100 * (0.5 * dur + 0.5 * (over == null ? 1 : 1 - _cl((over - 0.05) / 0.35, 0, 1))));
  const nm = _lc(s.name);
  let status, line, short;
  if (why) { status = 'toohard'; line = `Planned ${nm} (${plan} min, easy), but ${why}. Keep it truly easy.`; short = whyShort; }
  else {
    status = dur >= 0.85 ? 'completed' : dur >= 0.35 ? 'partly' : 'missed';
    line = status === 'completed' ? `${_minTxt(mn, plan)}, easy as planned${intensity ? ` (${intensity})` : ''}.`
                                  : `${mn} of ${plan} min planned${intensity ? ` (${intensity})` : ''}.`;
    short = status === 'completed' ? `${_minTxt(mn, plan)} · easy as planned` : `${mn} of ${plan} min`;
  }
  return { status, score, line, short, method, why: why || undefined };
}

// Key session without a stream (older exports, HR-only rides): duration plus "was it hard work at all"
function _compKeySummary(cx, s, a) {
  const plan = s.minutes || 60, dur = Math.min(1, a.mt / 60 / plan), mn = Math.round(a.mt / 60);
  const k = _classify(a, cx), hard = k.key, hr = a.hr ? `, average heart rate ${Math.round(a.hr)} bpm` : '';
  const method = a.if != null ? 'summary' : a.hr ? 'hr' : 'time';
  const score = Math.round(100 * (0.6 * dur + 0.4 * (hard ? 1 : 0)));
  let status, line, short;
  const kn = _KEY_SHORT[s.base || s.code] || 'the session';
  if (!hard) { status = 'tooeasy'; line = `${_minTxt(mn, plan)}, but the ride was too easy for ${_lc(s.name)}${a.if != null ? ` (IF ${a.if.toFixed(2)})` : hr ? hr.slice(1) : ''}.`;
               short = `${_minTxt(mn, plan)} · too easy for ${kn}`; }
  else { status = dur >= 0.85 ? 'completed' : 'partly';
         line = `${_minTxt(mn, plan)}, ridden as hard work${hr}. Interval detail needs a power stream.`;
         short = `${_minTxt(mn, plan)}, hard · no power for interval check`; }
  return { status, score, line, short, method };
}

function _compScore(cx, s, a) {
  if (s.key) {
    if (a.ps && a.ps.length && s.struct && s.struct.lo != null && cx.ftp) {
      // B76: exact seconds where given; a mixed rep (30/15s, over-unders, bursts) is scored on its average power
      const st = s.struct;
      const one = x => { const u = x.sub, on = x.onS ? x.onS / 60 : x.on;
        const avg = u ? (u.n * (u.aS * u.aP + u.bS * u.bP)) / (u.n * (u.aS + u.bS)) : null;
        return { ...x, on, ...(avg ? { p: +avg.toFixed(3), lo: +(avg * 0.95).toFixed(3), hi: +(avg * 1.08).toFixed(3) } : {}) }; };
      const k = { ...one(st), ...(st.blocks ? { blocks: st.blocks.map(one) } : {}) };       // session formats: per block
      return _compKey(cx, { ...s, struct: k }, a);
    }
    return _compKeySummary(cx, s, a);
  }
  return _compEasy(cx, s, a);
}

// Runs (B85 follow-up). A run has no stream: it is scored from duration plus the average graded pace against the
// threshold pace the plan used that morning (normalised graded pace a.ngp when the activity has it, else average pace
// with 0.5 km added per 100 m climbed), or the average heart rate against run LTHR when there is no pace (trail runs,
// runs without distance, no threshold pace). Trail runs and hill repeats are scored by heart rate and duration.
//   Key run: the whole run's average speed against what the session needs on average (warm-up and cool-down at 80 %,
//     work blocks at the target, recoveries at 70 % of threshold speed). Under 88 % of that = no work found (tooeasy);
//     completed = 94 % or more and at least 85 % of the planned minutes; else partly. Score = 60 % duration + 40 % pace.
//   Easy / long / recovery run: duration against the plan, and too hard when the average graded pace is more than 6 %
//     faster than the fastest easy pace (heart rate: 3 bpm above the easy cap).
//   Brick: the bike part is scored against the long ride (planned minutes without the run), the run part (a run on the
//     same day, 10 min or more) as a short easy run.
const RUN_COMP_CODES = ['RVO2', 'RTHR', 'RTMP', 'RHIL', 'ENDR', 'LONGR', 'RECR'];
const RUN_EASY_NAME = { ENDR: 'an easy run', LONGR: 'a long run', RECR: 'a recovery run', BRICK: 'a brick run' };
const _gPace = a => a.ngp > 0 ? a.ngp : a.dist >= 1 ? a.mt / (a.dist + 0.005 * (a.elev || 0)) : null;
function _compScoreRun(cx, s, a) {
  const RT = cx._rt || {}, st = s.struct || null;
  const T = (st && st.tp) || RT.pace || null, L = (st && st.lthr) || RT.lthr || null;
  const mins = a.mt / 60, plan = s.minutes || 60, dur = Math.min(1, mins / plan), mn = Math.round(mins);
  const gp = a.sport_type === 'TrailRun' ? null : _gPace(a);
  const usePace = !!(T && gp), pt = x => `${_paceTxt(x)} /km`;
  if (s.key) {
    const mx = _rkMix(st);                                 // B91: work and easy parts of any format; null on hills (no pace to check)
    let line, short, status, score, method = 'time', r = null;
    if (usePace && st && mx) {
      const wu = (st.wu + st.cd) * 60, work = mx.work, off = mx.off;
      const e = (wu * 0.80 + work * mx.f + off * 0.70) / (wu + work + off), need = T / e;
      r = (T / gp) / e; method = 'pace';
      const pace = `average pace ${pt(gp)}`;
      status = r < 0.88 ? 'tooeasy' : dur >= 0.85 && r >= 0.94 ? 'completed' : 'partly';
      score = Math.round(100 * (0.6 * dur + 0.4 * _cl((r - 0.85) / 0.12, 0, 1)));
      if (status === 'tooeasy') { line = `${_minTxt(mn, plan)}, but the run was too easy for the work blocks (${pace}, about ${pt(need)} needed).`; short = `${_minTxt(mn, plan)} · too easy for the work blocks`; }
      else { line = `${_minTxt(mn, plan)}, ${pace} (about ${pt(need)} needed for the work blocks).`; short = `${_minTxt(mn, plan)} · ${pace}`; }
    } else if (a.hr && L) {
      const hard = a.hr / L >= 0.90; method = 'hr';
      status = !hard ? 'tooeasy' : dur >= 0.85 ? 'completed' : 'partly';
      score = Math.round(100 * (0.6 * dur + 0.4 * (hard ? 1 : 0)));
      if (!hard) { line = `${_minTxt(mn, plan)}, but the run was too easy for the work blocks (average heart rate ${Math.round(a.hr)} bpm).`; short = `${_minTxt(mn, plan)} · too easy for the work blocks`; }
      else { line = `${_minTxt(mn, plan)}, average heart rate ${Math.round(a.hr)} bpm: hard work.`; short = `${_minTxt(mn, plan)} · average heart rate ${Math.round(a.hr)} bpm`; }
    } else {
      status = dur >= 0.85 ? 'completed' : 'partly'; score = Math.round(70 * dur);
      line = `${_minTxt(mn, plan)}. No pace or heart rate to check the work blocks.`; short = `${_minTxt(mn, plan)} · no pace to check`;
    }
    return { status, score, line, short, method, run: true };
  }
  // easy, long, recovery and brick runs
  const tp = s.targets && s.targets.pace, rec = s.code === 'RECR', nm = RUN_EASY_NAME[s.code] || 'an easy run';
  let over = null, method = 'time', why = null, whyShort = null, intensity = '';
  if (usePace && tp && tp.lo) {
    method = 'pace'; over = _cl((tp.lo - gp) / (tp.lo * 0.12), 0, 1);
    if (gp < tp.lo / 1.06) { why = `the average pace was ${pt(gp)} while easy runs stay slower than ${pt(tp.lo)}`; whyShort = `Average pace ${pt(gp)} · easy runs stay slower than ${pt(tp.lo)}`; }
    else intensity = `average pace ${pt(gp)}`;
  } else if (a.hr && L) {
    const lim = Math.round(L * (rec ? 0.85 : 0.89)); method = 'hr';
    over = _cl((a.hr - lim) / 15, 0, 1);
    if (a.hr > lim + 3) { why = `the average heart rate was ${Math.round(a.hr)} bpm while easy runs stay below ${lim} bpm`; whyShort = `Average HR ${Math.round(a.hr)} · easy runs stay under ${lim}`; }
    else intensity = `average heart rate ${Math.round(a.hr)} bpm`;
  }
  const score = Math.round(100 * (0.5 * dur + 0.5 * (over == null ? 1 : 1 - _cl((over - 0.05) / 0.35, 0, 1))));
  let status, line, short;
  if (why) { status = 'toohard'; line = `Planned ${nm} (${plan} min, easy), but ${why}. Keep it truly easy.`; short = whyShort; }
  else {
    status = dur >= 0.85 ? 'completed' : dur >= 0.35 ? 'partly' : 'missed';
    line = status === 'completed' ? `${_minTxt(mn, plan)}, easy as planned${intensity ? ` (${intensity})` : ''}.` : `${mn} of ${plan} min planned${intensity ? ` (${intensity})` : ''}.`;
    short = status === 'completed' ? `${_minTxt(mn, plan)} · easy as planned` : `${mn} of ${plan} min`;
  }
  return { status, score, line, short, method, why: why || undefined, run: true };
}
const _compScoreAny = (cx, s, a) => s.sport === 'run' ? _compScoreRun(cx, s, a)
  : _compScore(cx, s.brick ? { ...s, minutes: s.minutes - s.brick.run } : s, a);

function _compRun(c, today) {
  const out = { days: COMP_DAYS, sessions: [], byId: {}, byPlanned: {} };
  if (c._noComp || !c.activities || !c.series || !c.series.length) return out;
  // session variants: the window starts COMP_DAYS before this week's Monday at the latest, so the level as of Monday
  // (which the plan keeps all week) sees the same scored sessions on every day of the week; shown are the last COMP_DAYS days
  const show = _addDays(today, -(COMP_DAYS - 1)), m0 = _addDays(_mondayOf(today), -(COMP_DAYS - 1)), from = m0 < show ? m0 : show;
  const FAMS = ['bike', 'run'];
  const acts = { bike: {}, run: {} };              // trainings of the window by family and day; short runs only count on a brick day
  c.activities.filter(a => a.kind === 'training' && (_isBike(a) || _isRun(a)) && a.mt >= (_isRun(a) ? 600 : 1200) && a.date >= from && a.date <= today)
    .forEach(a => { const f = _isRun(a) ? 'run' : 'bike'; (acts[f][a.date] = acts[f][a.date] || []).push(a); });
  if (![...Object.keys(acts.bike), ...Object.keys(acts.run)].some(d => d >= show)) return out;   // nothing ridden in the shown days
  const usable = s => s && !s.test && (s.sport === 'run' ? RUN_COMP_CODES : ['VO2', 'THR', 'SST', 'AN', 'GRV', 'END', 'LONG', 'REC']).includes(s.code) ? s : null;
  const famOf = s => s.sport === 'run' ? 'run' : 'bike';
  const brickOf = s => s && s.brick ? { code: 'BRICK', name: 'Brick run', sport: 'run', key: false, minutes: s.brick.run,
                                         targets: { pace: s.brick.pace ? { lo: s.brick.pace.lo, hi: s.brick.pace.hi } : null } } : null;
  const plan = {}, next = {}, claimed = new Set(), res = [];
  for (let x = from; x <= today; x = _addDays(x, 1)) {
    const cc = { ...c, weather: null, activities: c.activities.filter(a => a.date < x), series: c.series.filter(r => r.date < x),
                 _noComp: true, _compHist: res.slice() };
    let M;
    try { M = _model(cc, x); } catch (e) { continue; }
    const pd = M.plan.days.find(p => p.date === x), nd = M.plan.days.find(p => p.date === _addDays(x, 1));
    plan[x] = pd ? pd.sess : null; next[x] = nd ? nd.sess : null;
    const cx = { ...c, _hr: M.mode === 'hr', _L: M.lthr, _rt: cc._rt || c._rt };
    const prev = _addDays(x, -1);
    for (const F of FAMS) {
      const P0 = usable(plan[x]) && famOf(plan[x]) === F ? plan[x] : F === 'run' ? brickOf(plan[x]) : null;
      const alts = [];
      const pm = usable(plan[prev]);
      if (pm && pm.key && famOf(pm) === F && !claimed.has(prev + '|' + pm.code)) alts.push({ s: pm, d: prev });
      const pp = usable(next[x]);
      if (pp && pp.key && famOf(pp) === F) alts.push({ s: pp, d: _addDays(x, 1) });
      const picks = [];
      for (const a of (acts[F][x] || []).filter(a => F === 'bike' || a.mt >= 1200 || (P0 && P0.code === 'BRICK')).sort((p, q) => q.mt - p.mt)) {
        let best = P0 ? { s: P0, d: x, r: _compScoreAny(cx, P0, a) } : null;
        const cand = alts.filter(al => !(P0 && P0.key && al.s.code === P0.code))
          .map(al => ({ ...al, r: _compScoreAny(cx, al.s, a) }))
          // a move needs evidence: intervals found in the stream, or (summary only) hard work of about the planned length
          .filter(al => !_noWork(al.r.status) && (al.r.method === 'power' || (a.mt / 60 >= 0.6 * al.s.minutes && a.mt / 60 <= 1.25 * al.s.minutes)))
          .sort((p, q) => q.r.score - p.r.score)[0];
        if (cand && (!best || !best.s.key || _noWork(best.r.status))) best = { ...cand, moved: true };
        if (best) picks.push({ a, ...best });
      }
      picks.sort((p, q) => (q.s.key && !_noWork(q.r.status)) - (p.s.key && !_noWork(p.r.status)) || 0);
      const pk = picks[0];
      if (pk) {
        claimed.add(pk.d + '|' + pk.s.code);
        const r = { id: pk.a.id, date: x, plannedDate: pk.d, moved: !!pk.moved, code: pk.s.code, name: pk.s.name, key: !!pk.s.key, lv: pk.s.level, sport: F,
                    status: pk.r.status, label: COMP_LABEL[pk.r.status], level: COMP_LEVEL[pk.r.status], score: pk.r.score,
                    line: (pk.moved ? `Moved from ${_fmtDay(pk.d)}. ` : '') + pk.r.line, method: pk.r.method,
                    short: pk.moved && pk.r.short.length <= 52 ? `Moved · ${pk.r.short}` : pk.r.short,
                    intervals: pk.r.intervals || undefined, why: pk.r.why, dayLabel: _fmtDay(x) };
        res.push(r);
      }
      // a key session of the day before that nobody did, and that was not planned again, is missed
      const y = prev, py = usable(plan[y]);
      if (py && famOf(py) === F && x <= _addDays(today, -1) && x > from && py.key && !claimed.has(y + '|' + py.code) && !(acts[F][y] || []).length &&
          !(usable(plan[x]) && plan[x].key && plan[x].code === py.code)) {
        const run = F === 'run';
        res.push({ id: null, date: null, plannedDate: y, moved: false, code: py.code, name: py.name, key: true, lv: py.level, sport: F, status: 'missed',
                   label: COMP_LABEL.missed, level: 'r', score: 0, method: 'none', dayLabel: _fmtDay(y),
                   line: run ? `No key run on ${_fmtDay(y)} or the day after.` : `No ${_lc(py.name)} ridden on ${_fmtDay(y)} or the day after.`,
                   short: run ? `No run on ${_fmtDay(y)} or the day after` : `No ride on ${_fmtDay(y)} or the day after` });
      }
    }
    // B89: the other sport's activity on a planned day (both mode; one family only, so a brick or a normal day is untouched)
    const ps = usable(plan[x]);
    if (c._sport === 'both' && ps && !res.some(r => r.date === x)) {
      const G = famOf(ps), F = G === 'run' ? 'bike' : 'run';
      const swapped = !(acts[G][x] || []).length ? (acts[F][x] || []).filter(a => a.mt >= 1200).sort((p, q) => q.mt - p.mt)[0] : null;
      if (swapped) {
        const mins = swapped.mt / 60, mn = Math.round(mins), plan0 = ps.minutes || 60, dur = Math.min(1, mins / plan0);
        const key = !!ps.key, status = key || dur < 0.85 ? 'partly' : 'completed';
        const score = key ? Math.round(60 * dur) : Math.round(100 * dur);
        const tail = key ? `key work not done, counted as a partly done day (${mn} of ${plan0} min).` : `counted as an easy day (${mn} of ${plan0} min).`;
        res.push({ id: swapped.id, date: x, plannedDate: x, moved: false, swap: true, code: 'SWAP', name: ps.name, key: false, lv: null, sport: F,
                   status, label: COMP_LABEL[status], level: COMP_LEVEL[status], score, method: 'time', dayLabel: _fmtDay(x),
                   line: `${COMP_SWAP[F]}${key ? ' (key session)' : ''}: ${tail}`, short: `${COMP_SWAP[F]}${key ? ' (key)' : ''}: ${mn} of ${plan0} min` });
        claimed.add(x + '|' + ps.code);
      }
    }
  }
  out.all = res.slice().sort((p, q) => (q.date || q.plannedDate).localeCompare(p.date || p.plannedDate));
  out.sessions = out.all.filter(r => (r.date || r.plannedDate) >= show);
  out.sessions.forEach(r => { if (r.id != null) out.byId[r.id] = r; else out.byPlanned[r.plannedDate] = r; });
  return out;
}

const _compOut = r => r ? { id: r.id, status: r.status, label: r.label, level: r.level, score: r.score, line: r.line, short: r.short, method: r.method,
  code: r.code, name: r.name, key: r.key, date: r.date, plannedDate: r.plannedDate, dayLabel: r.dayLabel, moved: r.moved || undefined,
  sport: r.sport, intervals: r.intervals, swap: r.swap || undefined } : undefined;

// How the plan reacts (key sessions only; the readiness functions are untouched). Families: VO2, THR (= THR + SST).
// Last two scored rides of a family within 3 weeks:
//   both not completed and below 97% of target on average  -> targets 2% lower
//   the last one not completed                             -> same targets (cancels a raise from an easy rating)
//   the last one completed with a score of 90+ (power stream)             -> same targets are kept (a raise still comes from the
//                                                             "how did it feel" rating, see RPE above)
// Too-hard easy rides: the next easy session gets a reminder of the cap. No-shows never change targets.
function _compReact(c, today) {
  const H = (c._compHist || []).filter(r => r.id != null && !r.swap && r.sport !== 'run' && r.date >= _addDays(today, -21) && r.date >= _addDays(today, -(COMP_DAYS - 1)) && r.date <= today);   // rides only: run records feed the run levels
  const out = { fam: {}, easy: null };
  const fam = r => r.code === 'SST' ? 'THR' : r.code;
  for (const k of ['VO2', 'THR']) {
    const L = H.filter(r => r.key && fam(r) === k).sort((p, q) => q.date.localeCompare(p.date));
    if (!L.length) continue;
    const [r1, r2] = L, nm = _lc(r1.name.replace(/ \(short\)$/, ''));
    const weak = r => r.status !== 'completed', lv = r => r.intervals ? _compMean(r.intervals.pct) / 100 : null;
    const how = r => r.intervals ? `${r.intervals.done} of ${r.intervals.planned} intervals` : `${_lc(r.label)}`;
    if (r2 && weak(r1) && weak(r2) && r1.method === 'power' && r2.method === 'power' && _compMean([lv(r1) || 0, lv(r2) || 0]) < 0.97)
      out.fam[k] = { f: 0.98, note: `${c._hr ? 'Stay in the lower half of the range' : 'Targets 2% lower'}: your last two ${nm} sessions (${r2.dayLabel}, ${r1.dayLabel}) fell short of the plan (${how(r2)}, then ${how(r1)}, below target power). Rebuild from there.` };
    else if (weak(r1) && r1.status !== 'toohard')
      out.fam[k] = { f: 1, note: `Same targets as last time (${how(r1)} on ${r1.dayLabel}). Finish every interval before the targets go up.` };
    else if (r1.status === 'completed' && r1.score >= 90 && r1.method === 'power')
      out.fam[k] = { f: null, note: `You nailed your last ${nm} session on ${r1.dayLabel} (score ${r1.score}). Targets stay; they go up when you rate a session easy.` };
  }
  const E = H.filter(r => !r.key).sort((p, q) => q.date.localeCompare(p.date))[0];
  if (E && E.status === 'toohard' && E.date >= _addDays(today, -7))
    out.easy = `Your last easy ride (${E.dayLabel}) was too hard: ${E.why}. Keep this one below the cap, also on climbs.`;
  return out;
}

// ── Races and events (B08) ────────────────────────────────────────────────────
// Feedback entries of type 'event' (one per race, same id = same race, newest wins):
//   {id, type: 'event', created, date, name, priority: 'A'|'B'|'C' (also sent as value), sport,
//    duration_h | distance_km, elevation_m, notes}; delete = the same id with value null.
// A races are periodised (base → build → peak → taper → race → recovery), B races get a mini-taper,
// C races are a hard training day. Every change to the plan gets a plain-language note.
const EV_PRIO = ['A', 'B', 'C'], EV_RANK = { A: 3, B: 2, C: 1 };
const EV_SPORTS = ['road', 'gravel', 'mtb', 'granfondo', 'tt', 'run', 'trail', 'triathlon', 'duathlon', 'other'];
const RUN_EV = ['run', 'trail'], MULTI_EV = ['triathlon', 'duathlon'];            // B85
// B85: standard race distances → [km, hours when no duration is given (multisport only; runs use your threshold pace)]
const EV_DIST = { run: { '5k': [5], '10k': [10], hm: [21.1], m: [42.2] }, trail: { '5k': [5], '10k': [10], hm: [21.1], m: [42.2] },
  triathlon: { sprint: [25.75, 1.4], olympic: [51.5, 2.6], '70.3': [113, 5.5], full: [226, 12] }, duathlon: { sprint: [27.5, 1.4], standard: [55, 2.7] } };
const EV_LABEL = { road: 'road race', gravel: 'gravel race', mtb: 'MTB race', granfondo: 'gran fondo', tt: 'time trial', run: 'run', trail: 'trail run', triathlon: 'triathlon', duathlon: 'duathlon', other: 'event' };
const EV_SPEED = { road: 32, granfondo: 27, gravel: 23, mtb: 15, tt: 38, run: 10, trail: 8, triathlon: 22, duathlon: 24, other: 25 };       // km/h on the flat
const EV_HOURS = { road: 3, granfondo: 4.5, gravel: 4, mtb: 2, tt: 1, run: 1, trail: 2, triathlon: 3, duathlon: 2, other: 2 };            // when nothing is given
// Race-specific emphasis: key sessions in build and peak, the sharpening session of race week, long-ride focus.
const EV_EMPH = {
  gravel:    { build: ['SST', 'THR'], peak: ['THR', 'SST'], tkey: 'THR', long: true, text: 'long rides and sweet spot / threshold durability' },
  granfondo: { build: ['SST', 'THR'], peak: ['THR', 'SST'], tkey: 'THR', long: true, text: 'long rides and sweet spot / threshold durability' },
  mtb:       { build: ['THR', 'VO2'], peak: ['VO2', 'THR'], tkey: 'VO2', long: false, text: 'threshold and VO2max for the punchy climbs' },
  road:      { build: ['THR', 'VO2'], peak: ['VO2', 'THR'], tkey: 'VO2', long: false, text: 'threshold and VO2max' },
  tt:        { build: ['THR', 'SST'], peak: ['THR', 'VO2'], tkey: 'THR', long: false, text: 'sustained threshold power' },
  run:       { build: ['THR', 'VO2'], peak: ['VO2', 'THR'], tkey: 'THR', long: false, text: 'threshold and VO2max, by heart rate' },
  trail:     { build: ['SST', 'AN'], peak: ['THR', 'AN'], tkey: 'THR', long: true, text: 'long runs, tempo and hills' },              // B85
  triathlon: { build: ['THR', 'SST'], peak: ['THR', 'VO2'], tkey: 'THR', long: true, text: 'threshold on the bike and the run, long sessions and bricks' },
  duathlon:  { build: ['THR', 'VO2'], peak: ['VO2', 'THR'], tkey: 'THR', long: false, text: 'threshold and VO2max, and bricks' },
  other:     { build: null, peak: null, tkey: 'THR', long: false, text: 'a balanced mix' },
};
// B76: a short road or MTB race (up to 1 h 30, crit-like) asks for short, punchy efforts: in peak weeks the
// anaerobic session takes the threshold slot. Everything else keeps EV_EMPH.
function _emph(e, sport) {
  const E = EV_EMPH[e.sport];
  // B85: a half marathon or longer asks for tempo, threshold and the long run
  if (sport && sport !== 'cycling' && e.sport === 'run' && e.hours >= 1.5) return { ...E, build: ['SST', 'THR'], peak: ['THR', 'SST'], long: true, text: 'tempo, threshold and the long run' };
  return E && (e.sport === 'road' || e.sport === 'mtb') && e.hours <= 1.5 ? { ...E, peak: ['VO2', 'AN'], text: 'VO2max and short, punchy efforts' } : E;
}
const _DNL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const _span = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 864e5);
const _num = (v, lo, hi) => v != null && v !== '' && isFinite(+v) && +v > lo && +v <= hi ? +v : null;

// Expected race intensity (IF) by duration: the longer, the lower; a time trial is ridden at threshold.
function _evIF(sport, h) {
  const i = h <= 1 ? 0.95 : h <= 2 ? 0.88 : h <= 3 ? 0.83 : h <= 5 ? 0.78 : 0.72;
  return +Math.min(1.0, i + (sport === 'tt' ? 0.03 : 0)).toFixed(2);
}
function _events(c) {
  const by = {};
  (c.feedback || []).filter(f => f && f.type === 'event' && f.id != null)
    .sort((a, b) => String(a.created || '').localeCompare(String(b.created || '')))
    .forEach(f => {
      const prio = EV_PRIO.includes(f.priority) ? f.priority : EV_PRIO.includes(f.value) ? f.value : null;
      if (f.value === null || !prio || !/^\d{4}-\d{2}-\d{2}$/.test(f.date || '')) delete by[f.id];
      else by[f.id] = { f, prio };
    });
  return Object.values(by).map(({ f, prio }) => {
    const sport = EV_SPORTS.includes(f.sport) ? f.sport : 'other';
    // B85: standard distances (run, trail: 5k / 10k / half / marathon; triathlon: sprint / olympic / 70.3 / full; duathlon)
    const rd = (EV_DIST[sport] || {})[f.race_distance] ? f.race_distance : null;
    const km = _num(f.distance_km, 0, 2000) || (rd ? EV_DIST[sport][rd][0] : null), elev = _num(f.elevation_m, 0, 20000);
    let hours = _num(f.duration_h, 0, 48), est = false;
    if (hours == null) {
      est = true;
      const T = c._rt && c._rt.pace;
      hours = rd && MULTI_EV.includes(sport) ? EV_DIST[sport][rd][1]
            : km && T && RUN_EV.includes(sport) ? 3600 * Math.pow(km * T / 3600, 1.06) / 3600 + (elev || 0) / 1000 * 0.6     // Riegel from your threshold pace
            : km ? km / EV_SPEED[sport] + (elev || 0) / 1000 * (RUN_EV.includes(sport) ? 0.6 : 0.5) : EV_HOURS[sport];
    }
    hours = Math.max(0.25, Math.min(48, hours));
    const ifv = _evIF(sport, hours);
    return { id: String(f.id), date: f.date, name: String(f.name || '').trim().slice(0, 80) || `${prio} ${EV_LABEL[sport]}`,
             prio, sport, hours: +hours.toFixed(2), est, km, elev, ifv, tss: Math.round(hours * ifv * ifv * 100),
             notes: f.notes ? String(f.notes).slice(0, 500) : null, ...(rd ? { raceDistance: rd } : {}) };
  }).sort((a, b) => a.date.localeCompare(b.date) || EV_RANK[b.prio] - EV_RANK[a.prio]);
}
// Taper length for an A race: longer events need more freshness (7–10 days).
// B85: runs taper by distance (marathon 14 days, half 10, shorter 7), a full or 70.3 triathlon like a long ride.
function _taperDays(e) {
  if (RUN_EV.includes(e.sport)) return e.raceDistance === 'm' || e.hours >= 3 ? 14 : e.raceDistance === 'hm' || e.hours >= 1.4 ? 10 : 7;
  if (e.sport === 'triathlon' && e.hours >= 8) return 14;
  return e.hours >= 4 ? 10 : e.hours >= 2 ? 8 : 7;
}
// Easy days after a race, scaled by the expected race load against your fitness (CTL).
function _recDays(e, ctl) {
  const r = e.tss / Math.max(20, ctl || 0);
  return e.prio === 'A' ? Math.min(5, Math.max(2, Math.round(r)))
       : e.prio === 'B' ? Math.min(3, Math.max(1, Math.round(r * 0.6))) : 1;
}
function _miniTaper(e) { return e.hours >= 3 ? 3 : 2; }
// Where a B or C race sits relative to the A races: normal, inside the taper (it becomes the last
// hard effort), or too close to the A race / inside its recovery (ride easy or skip: A wins).
function _evMode(e, EV, ctl) {
  if (e.prio === 'A') return { mode: 'normal' };
  for (const a of EV) {
    if (a.prio !== 'A' || a.id === e.id) continue;
    const g = _span(e.date, a.date);
    if (g >= 0 && g <= 4) return { mode: 'easy', a, g };
    if (g > 4 && g <= _taperDays(a)) return { mode: 'taper', a, g };
    if (g < 0 && -g <= _recDays(a, ctl)) return { mode: 'easy', a, g };
  }
  return { mode: 'normal' };
}
// Season phase relative to the next A race (or the recovery after the last one).
function _phase(EV, today, ctl) {
  const lastA = EV.filter(e => e.prio === 'A' && e.date < today).pop();
  const nextA = EV.find(e => e.prio === 'A' && e.date >= today);
  const LBL = { base: 'Base', build: 'Build', peak: 'Peak', taper: 'Taper', raceweek: 'Race week', race: 'Race day', recovery: 'Post-race recovery' };
  const RAMP = { base: 3, build: 4, peak: 1, taper: null, raceweek: null, race: null, recovery: null };
  const out = (key, e, d) => ({ key, label: LBL[key], ev: e, daysToRace: d, weeksToRace: d != null ? Math.ceil(d / 7) : null, ramp: RAMP[key] });
  if (nextA) {
    const d = _span(today, nextA.date), T = _taperDays(nextA);
    const key = d === 0 ? 'race' : d <= 6 ? 'raceweek' : d <= T ? 'taper' : d <= T + 14 ? 'peak' : d <= T + 14 + 56 ? 'build' : 'base';
    if (lastA && _span(lastA.date, today) <= _recDays(lastA, ctl) && !['race', 'raceweek', 'taper'].includes(key)) {
      const p = out('recovery', lastA, null); p.next = nextA; return p;
    }
    return out(key, nextA, d);
  }
  if (lastA && _span(lastA.date, today) <= _recDays(lastA, ctl)) return out('recovery', lastA, null);
  return null;
}
// Fuelling for race day: carbs per hour by duration and intensity (runs tolerate a little less).
function _fuel(e) {
  const h = e.hours, run = RUN_EV.includes(e.sport);
  let t;
  if (h < 1) t = 'Under an hour: no food needed during the race; a few sips of sports drink (or a carb mouth rinse) are enough. A normal carb-rich meal 2–3 h before.';
  else if (h < 2) t = `${run ? '30–45' : '30–60'} g carbs per hour (sports drink plus a gel), starting in the first 20 minutes. Breakfast with 1–2 g carbs per kg body weight 2–3 h before.`;
  else if (h < 3) t = `${run ? '45–60' : '60–80'} g carbs per hour from the first 20 minutes, 500–750 ml fluid per hour.`;
  else t = `${run ? '60–80' : '80–90'} g carbs per hour (up to 90–120 g if your gut is trained to it, glucose + fructose mixes), from the first 20–30 minutes; 500–750 ml fluid and 300–600 mg sodium per hour, more in the heat.`;
  if (h >= 1.5) t += ' The day before: carb-rich meals (about 6–8 g per kg body weight), little fibre.';
  return t;
}
// ── Session fuelling (B15) ────────────────────────────────────────────────────
// sess.fuel on every planned session and race: carbs per hour by duration and intensity, fluid per hour,
// a bottle/gel plan, a timing and pre-ride note. Plain language, generic (no brands, no medical advice).
// Race days use the race-day table of _fuel above, so the race note and the session object always agree.
// Training (g carbs per hour; hard = IF >= 0.80, easy = IF < 0.70):
//   under 75 min and not hard: none (water); 60–74 min and hard: 30; 75–150 min: 30–60 (easy 30–45, hard 45–60);
//   over 150 min: 60–90 (easy 60–75). Goal inside the band: base phase → low end, A race ahead → high end, else middle.
// The plan uses one 500 ml bottle of sports drink (about 6 %, 30 g) per hour and gels of 25 g for the rest.
const FUEL_DRINK_G = 30, FUEL_DRINK_ML = 500, FUEL_GEL_G = 25;
function _carbBand(min, ifv, run, race) {
  if (race) {
    const h = min / 60;
    if (h < 1) return null;
    const t = h < 2 ? (run ? [30, 45] : [30, 60]) : h < 3 ? (run ? [45, 60] : [60, 80]) : (run ? [60, 80] : [80, 90]);
    return { lo: t[0], hi: t[1] };
  }
  const hard = ifv >= 0.80, easy = ifv < 0.70;
  if (min < 75) return hard && min >= 60 ? { lo: 30, hi: 30 } : null;
  const t = min <= 150 ? (hard ? [45, 60] : easy ? [30, 45] : [30, 60]) : (easy ? [60, 75] : [60, 90]);
  return { lo: t[0], hi: t[1] };
}
function _sessFuel(c, s, wx) {
  const min = Math.round(s.dur || 0);
  if (!min || s.code === 'REST' || s.base === 'REST') return null;
  const ifv = s.ifv || 0.6, hard = ifv >= 0.80, race = !!s.race && !s.easy, aRace = race && s.prio === 'A';
  const run = s.sport === 'run' || RUN_EV.includes(s.sport), hours = min / 60, ph = c._phase || null;
  const b = _carbBand(min, ifv, run, race);
  const goal = aRace ? 'hi' : (!race && ph && ph.key === 'base') ? 'lo' : 'mid';
  const carbs = !b ? 0 : Math.round((goal === 'hi' ? b.hi : goal === 'lo' ? b.lo : (b.lo + b.hi) / 2) / 5) * 5;
  const fluidOn = min >= 60 || (hard && min >= 45), F = hard || race ? 750 : 500;
  const notes = [];
  let plan, timing = null, pre = null, gels = 0, perH = 0;
  if (!carbs) {
    plan = race ? 'A few sips of sports drink (or a carb mouth rinse) are enough.'
                : fluidOn ? 'Water is enough: about 500 ml an hour.' : 'Water is enough; drink to thirst.';
  } else {
    gels = Math.max(0, Math.round((carbs - FUEL_DRINK_G) / FUEL_GEL_G));
    perH = FUEL_DRINK_G + gels * FUEL_GEL_G;
    plan = `1 bottle of sports drink (${FUEL_DRINK_ML} ml, about ${FUEL_DRINK_G} g) per hour` +
           (gels ? ` + ${gels} gel${gels > 1 ? 's' : ''} (about ${FUEL_GEL_G} g each)` : '') +
           (F > FUEL_DRINK_ML ? `, plus water to about ${F} ml` : '') + '.';
    if (min >= 75) timing = min >= 180 && gels ? 'Start drinking early; the first hour on the drink alone, gels from the second hour on.'
                                              : 'Start within the first 20–30 min, then small amounts every 15–20 min.';
    if (race) pre = hours >= 2.5 ? 'Breakfast or a meal 2–3 h before with about 1–2 g carbs per kg body weight, low in fibre; a small snack 30–60 min before.'
      : 'A carb-rich snack 1–2 h before, then a small one 30 min before.';
    else if (min >= 150) pre = 'A carb-rich meal 2–3 h before (about 1–2 g carbs per kg body weight), low in fibre; a small snack 30–60 min before.';
    else if (min >= 90) pre = 'A carb-rich snack 1–2 h before (toast, porridge, a banana or similar).';
    else if (hard && min >= 60) pre = 'A small carb snack 30–60 min before.';
    if (race && hours >= 1.5) notes.push('The day before: carb-rich meals (about 6–8 g per kg body weight), little fibre.');
    if (race && aRace) notes.push('Race day: use only what you have practised on long training rides.');
    else if (!race && min >= 120 && ph && ph.ev && ph.ev.prio === 'A' && ph.daysToRace != null && ph.daysToRace <= 56 &&
             ['base', 'build', 'peak'].includes(ph.key))
      notes.push(`Gut training: practise this plan on long rides before ${ph.ev.name}, so the same intake works on race day.`);
  }
  // Heat (B16): with a forecast for the ride the hint is data-driven (from 25 °C); without one it stays the generic line.
  const heat = wx && wx.tmax != null ? (wx.tmax >= WX.hot ? 2 : wx.tmax >= WX.heat ? 1 : 0) : null;
  if (heat) {
    const t = Math.round(wx.tmax);
    notes.push(heat === 2
      ? `Hot: ${t} °C forecast during the ride. Drink about 500 ml more per hour (up to 1 litre an hour) with 600–1000 mg sodium per hour, start well hydrated, take cold bottles and ride the first part easy; if your heart rate drifts up, ease off.`
      : `Warm: ${t} °C forecast during the ride. Drink about 250 ml more per hour (750–1000 ml in total) and add 500–700 mg sodium per hour.`);
  } else if (heat === null && fluidOn) notes.push('Hot or humid day: add about 250 ml an hour.');
  const band = !b ? null : b.lo === b.hi ? `about ${b.lo} g` : `${b.lo}–${b.hi} g`;
  return {
    carbs: band ? `${band} carbs per hour` : race ? 'Sips only' : 'No food needed',
    fluid: heat === 2 && min >= 30 ? '750–1250 ml per hour' : heat === 1 && min >= 30 ? '750–1000 ml per hour' : fluidOn ? '500–750 ml per hour' : null,
    plan, timing, pre, notes,
    totalG: perH ? Math.round(perH * hours / 5) * 5 : null,   // what the plan adds up to, over the session
  };
}
// ── Weather (B16) ─────────────────────────────────────────────────────────────
// c.weather (coach.json, built by the Worker from Open-Meteo for the athlete's rounded home location; absent
// without a location = the whole feature is off): {v: 1, local_date, local_hour, days: {date: {tmax, tmin, rain,
// pop, wind, gust, sunrise, sunset, dl, h: {t, r, p, w, g}}}}, h = 24 hourly values (index = local hour):
// °C, mm, rain probability %, wind km/h, gusts km/h. Today and the next 6 days.
// Riding window: the best stretch of whole hours inside daylight (sunrise to sunset; today only from the hour of the
// forecast on) as long as the session. A day is unfit for an outdoor END / LONG ride of an hour or more when even the
// best window has one of: heavy rain (>= 5 mm, or >= 70 % average probability with >= 2 mm), ice risk (min temp
// <= 1 °C and >= 0.3 mm of rain in the 8 h before or during the ride), gusts >= 50 km/h, or fewer daylight hours
// than the ride needs. Then: swap with a dry day within 3 days when that keeps hard and easy days apart, else offer
// the indoor version (steady Z2, 85–115 % of the TSS, at most 3 h). Races, openers and key sessions are never moved.
// Heat: from 25 °C in the window the fuelling note is data-driven (see _sessFuel).
const WX = { rain: 5, pop: 70, popMm: 2, ice: 1, wet: 0.3, wetBack: 8, gust: 50, heat: 25, hot: 30, minRide: 60, swapDays: 3 };
const _DAYL = d => _DNL[new Date(d + 'T12:00:00').getDay()];
const _wxData = (c, d) => { const W = c && c.weather; return W && W.v === 1 && W.days && W.days[d] ? W : null; };
const _wxMin = t => t ? +t.slice(0, 2) * 60 + +t.slice(3, 5) : null;
const _wxHH = h => `${String(h).padStart(2, '0')}:00`;
const _wxN = x => +(+x).toFixed(1);
function _wxAt(W, d, h, k) {
  if (h < 0) { d = _addDays(d, -1); h += 24; }
  const D = W.days[d], v = D && D.h && D.h[k] ? D.h[k][h] : null;
  return v == null ? null : v;
}
function _wxEval(W, d, s, n) {
  const vals = (k, a, b) => { const o = []; for (let h = a; h < b; h++) { const v = _wxAt(W, d, h, k); if (v != null) o.push(v); } return o; };
  const sum = a => a.reduce((x, y) => x + y, 0);
  const rainA = vals('r', s, s + n), pA = vals('p', s, s + n), tA = vals('t', s, s + n), wA = vals('w', s, s + n), gA = vals('g', s, s + n);
  const rain = sum(rainA), pop = pA.length ? sum(pA) / pA.length : null;
  const tmin = tA.length ? Math.min(...tA) : null, tmax = tA.length ? Math.max(...tA) : null;
  const wind = wA.length ? Math.max(...wA) : null, gust = gA.length ? Math.max(...gA) : null;
  const wet = sum(vals('r', s - WX.wetBack, s + n)) >= WX.wet;
  const reasons = [];
  if (rain >= WX.rain || (pop != null && pop >= WX.pop && rain >= WX.popMm)) reasons.push('rain');
  if (tmin != null && tmin <= WX.ice && wet) reasons.push('ice');
  if (gust != null && gust >= WX.gust) reasons.push('gust');
  return { s, e: s + n, rain, pop, tmin, tmax, wind, gust, reasons };
}
const _wxLess = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };
// The best riding window of a session of `minutes` on day d (null without a forecast for that day).
function _wxWindow(c, d, minutes) {
  const W = _wxData(c, d);
  if (!W) return null;
  const D = W.days[d];
  let sh = D.sunrise ? Math.ceil(_wxMin(D.sunrise) / 60) : 7;
  const eh = D.sunset ? Math.floor(_wxMin(D.sunset) / 60) : 19;
  if (d === W.local_date && W.local_hour != null) sh = Math.max(sh, W.local_hour);
  const n = Math.max(1, Math.ceil(minutes / 60)), avail = Math.max(0, eh - sh);
  if (avail < n) {                                         // not enough daylight for the ride
    const w = avail ? _wxEval(W, d, sh, avail) : { s: sh, e: sh, rain: 0, pop: null, tmin: null, tmax: null, wind: null, gust: null, reasons: [] };
    return { ...w, reasons: ['dark', ...w.reasons], dark: true, avail, W, D };
  }
  let best = null;
  for (let s = sh; s + n <= eh; s++) {
    const w = _wxEval(W, d, s, n);
    const key = [w.reasons.length, w.rain, w.gust || 0, Math.abs(s - 9)];
    if (!best || _wxLess(key, best.key)) best = { ...w, key };
  }
  return { ...best, avail, W, D };
}
function _wxReasonText(w, minutes) {
  const hrs = Math.max(1, w.e - w.s), dayMm = w.D && w.D.rain != null ? Math.round(w.D.rain) : null;
  const r = { rain: `rain (${_wxN(w.rain)} mm even in the best ${hrs} h window${dayMm != null && dayMm > w.rain ? `, ${dayMm} mm over the day` : ''})`, ice: `ice risk (${Math.round(w.tmin)} °C and wet roads)`,
              gust: `gusts up to ${Math.round(w.gust)} km/h`,
              dark: `only about ${w.avail} h of daylight for a ${_fmtH(minutes * 60)} ride` };
  return w.reasons.map(k => r[k]).join(', ');
}
// Indoor version of an outdoor endurance / long ride: same intent (steady Z2), 85–115 % of its TSS, at most 3 h.
function _wxIndoor(s) {
  if (!s || !s.dur) return null;
  const ifv = s.dur <= 90 ? s.ifv : Math.min(0.73, (s.ifv || 0.68) + 0.05);
  const tssOf = m => m / 60 * ifv * ifv * 100;
  let dur = s.dur;
  if (s.dur > 90) {
    let bestD = null;
    for (let m = 60; m <= Math.min(180, s.dur); m += 15) {
      const r = tssOf(m) / (s.tss || tssOf(s.dur)), ok = r >= 0.85 && r <= 1.15;
      if (!bestD || (ok && !bestD.ok) || (ok === bestD.ok && Math.abs(r - 0.9) < Math.abs(bestD.r - 0.9))) bestD = { m, r, ok };
    }
    dur = bestD ? bestD.m : s.dur;
  }
  const tss = Math.round(tssOf(dur));
  return { minutes: dur, dur: _fmtH(dur * 60), tss, ifv, text: `${_fmtH(dur * 60)} indoors, steady Z2 (about ${tss} TSS)` };
}
const _wxIcon = w => w.reasons.includes('ice') ? 'ice' : w.reasons.includes('gust') ? 'wind' : w.reasons.includes('rain') || w.rain >= 1 || (w.pop != null && w.pop >= 60) ? 'rain'
  : w.tmax != null && w.tmax >= WX.heat ? 'heat' : w.pop != null && w.pop >= 40 ? 'cloud' : 'sun';
// Compact weather of one day for the plan (null without a forecast): numbers are those of the best riding window.
function _wxDay(c, d, sess) {
  const minutes = sess && sess.dur ? sess.dur : 120;
  const w = _wxWindow(c, d, minutes);
  if (!w) return null;
  const D = w.D, bits = [];
  if (w.tmin != null) bits.push(w.tmin === w.tmax || Math.round(w.tmin) === Math.round(w.tmax) ? `${Math.round(w.tmax)} °C` : `${Math.round(w.tmin)}–${Math.round(w.tmax)} °C`);
  bits.push(w.rain >= 0.1 ? `rain ${_wxN(w.rain)} mm${w.pop != null ? ` (${Math.round(w.pop)} %)` : ''}` : 'dry');
  if (w.wind != null) bits.push(`wind ${Math.round(w.wind)} km/h${w.gust != null && w.gust >= w.wind + 8 ? `, gusts ${Math.round(w.gust)}` : ''}`);
  if (D.dl != null) bits.push(`${_wxN(D.dl)} h daylight`);
  return { tmax: w.tmax, tmin: w.tmin, rain: _wxN(w.rain), pop: w.pop != null ? Math.round(w.pop) : null,
           wind: w.wind, gust: w.gust, dayTmax: D.tmax, dayTmin: D.tmin, dayRain: D.rain, dl: D.dl, sunrise: D.sunrise, sunset: D.sunset,
           from: w.dark ? null : _wxHH(w.s), to: w.dark ? null : _wxHH(w.e), reasons: w.reasons, minutes, heat: w.tmax != null && w.tmax >= WX.heat,
           icon: _wxIcon(w), line: bits.join(' · '), alert: null, alt: null, moved: null };
}

function _raceSess(c, e, mode) {
  const dur = Math.round(e.hours * 60), easy = mode === 'easy';
  const ifv = easy ? 0.68 : e.ifv, tss = Math.round(dur / 60 * ifv * ifv * 100);
  const L = _lthr(c);
  const what = [`${e.prio} ${EV_LABEL[e.sport]}`, `${e.est ? '≈ ' : ''}${_fmtH(dur * 60)}`, e.km ? `${Math.round(e.km)} km` : null,
                e.elev ? `${Math.round(e.elev)} m climbing` : null].filter(Boolean).join(' · ');
  let pace;
  if (easy) pace = 'Ride it as an easy training ride (Z2, no racing): your A race comes first.';
  else if (e.sport === 'tt') pace = 'Warm up 20–25 min with 2–3 × 1 min hard. Start at threshold, not above it, and empty the tank in the last quarter.';
  else if (e.hours >= 2.5) pace = `Warm up 10–15 min easy. Start controlled: the first hour below threshold (${c._hr ? `heart rate under ${Math.round(L * 0.95)} bpm` : `under ${Math.round(c.ftp * 0.9)} W`}); long races are decided late.`;
  else pace = 'Warm up 15–20 min with 2–3 short hard efforts, then race.';
  return { code: 'RACE', base: 'RACE', name: e.name + (easy ? ' (easy)' : ''), zone: 'Race', zi: easy ? 1 : 4, dur, ifv, tss,
           key: false, race: true, easy, sport: e.sport, prio: e.prio, pw: !c._hr && c.ftp && !easy ? `≈ ${Math.round(c.ftp * ifv)} W average (IF ${ifv.toFixed(2)})` : null,
           hr: easy ? `< ${Math.round(L * 0.89)} bpm` : e.sport === 'tt' ? `${Math.round(L * 0.97)}–${Math.round(L * 1.02)} bpm`
             : e.hours >= 2.5 ? `< ${Math.round(L * 0.95)} bpm in the first hour` : `${Math.round(L * 0.92)}–${L} bpm`,
           desc: `${what}. ${pace} Fuelling: ${_fuel(e)}` };
}
// Day roles of one week (index → role) from all races that touch it: taper, opener, race, recovery.
function _eventRoles(EV, days, ctl) {
  const R = {}, dayEv = {};
  const idx = Object.fromEntries(days.map((d, i) => [d, i]));
  const set = (d, r) => {
    const i = idx[d];
    if (i === undefined) return;
    const cur = R[i];
    if (cur) {
      const cr = EV_RANK[cur.ev.prio], nr = EV_RANK[r.ev.prio];
      if (cur.role === 'race' && r.role !== 'race' && cr >= nr) return;     // a race day is never turned into taper / recovery of an equal or lower race
      if (r.role !== 'race' && nr < cr) return;                              // a lower-priority race never overrides a higher one
      if (r.role !== 'race' && cur.role !== 'race' && nr === cr && cur.role === 'opener') return;
    }
    R[i] = r;
  };
  const order = [...EV].sort((a, b) => EV_RANK[a.prio] - EV_RANK[b.prio] || a.date.localeCompare(b.date));
  for (const e of order) {
    const m = _evMode(e, EV, ctl), at = n => _addDays(e.date, n);
    if (idx[e.date] !== undefined) (dayEv[idx[e.date]] = dayEv[idx[e.date]] || []).push({ e, m });
    if (e.prio === 'A') {
      set(at(0), { role: 'race', ev: e, m });
      set(at(-1), { role: 'opener', ev: e });
      set(at(-2), { role: 'rest', ev: e });
      set(at(-3), { role: 'tkey', ev: e });
      set(at(-4), { role: 'easy', ev: e, min: 60 });
      const n = _recDays(e, ctl);
      for (let k = 1; k <= n; k++) set(at(k), { role: k === 1 ? 'rest' : 'recovery', ev: e, post: true, n, k });
    } else if (m.mode === 'easy') {
      set(at(0), { role: 'race', ev: e, m });
    } else if (e.prio === 'B') {
      set(at(0), { role: 'race', ev: e, m });
      if (m.mode === 'normal') {
        set(at(-1), { role: 'opener', ev: e });
        for (let k = 2; k <= _miniTaper(e); k++) set(at(-k), { role: 'easy', ev: e, min: k === 2 ? 45 : 60 });
      }
      const n = m.mode === 'taper' ? 1 : _recDays(e, ctl);
      for (let k = 1; k <= n; k++) set(at(k), { role: k === 1 && n >= 2 ? 'rest' : 'recovery', ev: e, post: true, n, k });
    } else {
      set(at(0), { role: 'race', ev: e, m });
      set(at(1), { role: 'recovery', ev: e, post: true, n: 1, k: 1 });
    }
  }
  return { R, dayEv };
}

// Long-ride day (B59, feedback long_day): the week template with Saturday's session (the long one) on day L
// (0 = Monday). The day after it is easy, the two key sessions stay apart and never follow the long ride.
function _tmpl(T, L) {
  if (L == null || L === 5) return T;
  const rest = T.filter((x, i) => i !== 5), out = Array(7).fill(null);
  const take = pred => { const k = rest.findIndex(pred); return k < 0 ? null : rest.splice(k, 1)[0]; };
  const isK = x => x === 'K' || x === 'OPEN';
  out[L] = T[5];
  if (L + 1 < 7) out[L + 1] = take(x => x === 'REC') || take(x => x === 'REST') || take(x => !isK(x));
  for (const i of [1, 3, 2, 4, 5, 0, 6]) {
    if (out[i] || !rest.some(isK) || (i > 0 && isK(out[i - 1])) || (i < 6 && isK(out[i + 1]))) continue;
    out[i] = take(isK);
  }
  if (rest.includes('REST')) { const i = [0, 4, 2, 6, 3, 1, 5].find(x => !out[x]); if (i !== undefined) out[i] = take(x => x === 'REST'); }
  for (let i = 0; i < 7; i++) if (!out[i]) out[i] = rest.shift() || 'REST';
  return out;
}
const _KEYC = ['VO2', 'THR', 'SST', 'AN', 'GRV', 'RVO2', 'RTHR', 'RTMP', 'RHIL'];   // B85: run keys (both mode codes)
// ── Indoor / outdoor per weekday (B82) ────────────────────────────────────────
// Setting 'venue' {venue: {"1": auto|indoor|outdoor, …}} (1 = Monday). Auto: the share of indoor (trainer) rides on that
// weekday in the last 8 weeks; 3 or more rides and half or more indoor → indoor, else outdoor (outdoor without enough
// rides). A long ride on Saturday or Sunday stays outdoor on auto; only the setting puts it indoors. Plan sessions get
// `venue`. Key sessions: indoor = exact durations and targets for ERG; outdoor = efforts within a ride on a steady climb
// or flat road, targets about 3 % FTP wider. An indoor long ride is at most 2 h 30. Workout files by venue: see _wkPlan.
const VENUE = { weeks: 8, minRides: 3, share: 0.5, wide: 0.03, longMax: 150 };
function _venueHist(c, acts, today) {
  const from = _addDays(today, -7 * VENUE.weeks), h = {};
  for (let d = 1; d <= 7; d++) h[d] = { rides: 0, indoor: 0 };
  (acts || []).forEach(a => {
    if (a.kind !== 'training' || _isRun(a) || a.date < from || a.date >= today || !(a.mt > 0)) return;
    if (STRENGTH.includes(a.sport_type)) return;
    const wd = (new Date(a.date + 'T12:00:00').getDay() + 6) % 7 + 1;
    h[wd].rides++; if (a.trainer) h[wd].indoor++;
  });
  return h;
}
// the venue of every weekday: { setting, venue, source: 'setting' | 'history' | 'default', rides, indoor }
function _venueDays(c, acts, today) {
  const H = _venueHist(c, acts, today), set = c._venuePref || {};
  return [1, 2, 3, 4, 5, 6, 7].map(d => {
    const h = H[d], base = { weekday: d, setting: set[d] || 'auto', rides: h.rides, indoor: h.indoor };
    if (set[d]) return { ...base, venue: set[d], source: 'setting' };
    if (h.rides >= VENUE.minRides) return { ...base, venue: h.indoor / h.rides >= VENUE.share ? 'indoor' : 'outdoor', source: 'history' };
    return { ...base, venue: 'outdoor', source: 'default' };
  });
}
function _venueText(v) {
  return v.source === 'setting' ? `${v.venue === 'indoor' ? 'Indoor' : 'Outdoor'}: set in your settings`
    : v.source === 'history' ? `${v.venue === 'indoor' ? 'Indoor' : 'Outdoor'}: ${v.indoor} of your last ${v.rides} rides on this weekday were indoors`
    : 'Outdoor: not enough rides on this weekday to tell';
}
// ── Training style and recovery rhythm (B80, B81) ─────────────────────────────
// Style (setting 'style'): which key sessions a normal week gets. balanced (default, unchanged): VO2max + threshold,
// threshold first after a lot of Z4+; polarised (about 80/20): VO2max + threshold, endurance strictly Z1–Z2, no sweet
// spot or tempo (also no late efforts on the long ride; a race focus keeps its race-specific work, sweet spot becomes
// threshold); sweetspot: sweet spot + threshold (sweet spot + VO2max after 6 weeks with little Z4+), the long ride
// keeps its late efforts. Race-focus weeks (B08) keep their race-specific keys.
// Time-crunched (setting 'crunch', B80): build and maintain weeks only. Build weeks get 3 key sessions (Mon, Wed, Fri)
// and a long ride of 2 h (at most 2 h 30), maintain weeks 2; endurance rides are not stretched (at most their template
// length) and there are no recovery spins. The load target, the ramp guard and every safety rule are unchanged; when
// the shorter week holds less than the target, the target becomes what the week holds. Suggested (not applied) when
// the last 4 weeks averaged 6 h or less, or your hours setting is 6 h or less.
const STYLE_LABEL = { balanced: 'Balanced', polarised: 'Polarised', sweetspot: 'Sweet spot' };
const STYLE_TARGET = { balanced: [0.80, 0.10, 0.10], polarised: [0.80, 0.05, 0.15], sweetspot: [0.70, 0.22, 0.08] };
const CRUNCH_HOURS = 6;
function _styleKeys(style, d6) {
  if (style === 'polarised') return ['VO2', 'THR'];
  if (style === 'sweetspot') return d6.high != null && d6.high < 0.08 ? ['SST', 'VO2'] : ['SST', 'THR'];
  return d6.high != null && d6.high > 0.15 ? ['THR', 'VO2'] : ['VO2', 'THR'];
}
// Time-crunched build week (B80): the long ride on day L (default Sunday), key days the day before it and every
// second day back (never Monday, never the day after the long ride), one 45-min endurance ride, rest days otherwise.
function _crunchT(L) {
  const T = Array(7).fill('REST'); T[L] = 'LONG120';
  const K = [];
  for (const i of [L - 1, L - 3, L - 5, L + 2, L + 4])
    if (K.length < 3 && i >= 1 && i < 7 && i !== L + 1 && !K.some(k => Math.abs(k - i) < 2)) K.push(i);
  K.forEach(i => { T[i] = 'K'; });
  const e = [...Array(7).keys()].find(i => i >= 1 && T[i] === 'REST' && i !== L + 1 && K.some(k => Math.abs(k - i) === 1));
  if (e !== undefined) T[e] = 'END45';
  return T;
}
function _styleLine(style, crunch, keysN) {
  const s = style === 'polarised'
    ? 'Polarised style: the key sessions are VO2max and threshold, every other ride stays strictly in Z1–Z2 (no sweet spot or tempo).'
    : style === 'sweetspot' ? 'Sweet spot style: more sweet spot and threshold, fewer VO2max sessions; a good fit for low volume.' : '';
  const t = crunch ? `Time-crunched: ${keysN} key session${keysN === 1 ? '' : 's'}, shorter endurance rides and no junk miles; load and ramp limits unchanged.` : '';
  return [s, t].filter(Boolean).join(' ');
}
// Planned intensity distribution of a week (model.week.dist): minutes in low (Z1–Z2), mid (Z3, sweet spot, tempo) and
// high (Z4+). Ridden sessions by their zones (_bands); planned ones by their structure: the work part of the key
// sessions (sweet spot and torque or surge gravel sessions mid, the rest high), the long ride's late efforts mid,
// openers high, races mid; everything else low.
function _dist(c, fin, firstPlan, doneTrain, style) {
  const m = [0, 0, 0];
  doneTrain.forEach(a => _bands(a, c).forEach((v, i) => { m[i] += v / 60; }));
  fin.forEach((s, i) => {
    if (i < firstPlan || !s || !s.dur) return;
    let hi = 0, mid = 0;
    if (s.race) mid = s.dur;
    else if (s.key && s.struct) {
      const w = Math.min(s.dur, s.struct.reps * (s.struct.onS != null ? s.struct.onS / 60 : s.struct.on));
      if (s.base === 'SST' || s.base === 'RTMP' || (s.base === 'GRV' && !/^Z5/.test(s.zone || ''))) mid = w; else hi = w;
    } else if (s.base === 'OPEN' || s.base === 'OPENR') hi = 3;
    else if (s.base === 'PRE') hi = 4;
    if (s.late) mid += s.late.reps * s.late.on;
    m[0] += Math.max(0, s.dur - hi - mid); m[1] += mid; m[2] += hi;
  });
  const T = m[0] + m[1] + m[2], tg = STYLE_TARGET[style] || STYLE_TARGET.balanced;
  const sh = x => T ? +(x / T).toFixed(2) : null;
  return { low: sh(m[0]), mid: sh(m[1]), high: sh(m[2]), minutes: { low: Math.round(m[0]), mid: Math.round(m[1]), high: Math.round(m[2]) },
           target: { low: tg[0], mid: tg[1], high: tg[2] }, style };
}
// Recovery rhythm (B81): how many build weeks before a recovery week. Setting 'rhythm': auto (default), 2+1 or 3+1.
// Auto looks at the build blocks (2 or more weeks in a row with fitness +2 or more) that started in the last 12 weeks,
// from the load series and Apple Health, and compares week 2 (and week 3) of each block with its week 1:
//   HRV (weekly mean) down more than 5 % · resting HR up 3 bpm or more · sleep down 0.5 h or more
//   · RPE of the key sessions up 1 step or more · share of completed key sessions down by half or more (2+ scored a week)
// A block counts when at least one of these has data in both weeks; the last 3 such blocks decide.
//   fewer than 2 blocks                                          → 3+1 (default: too little data)
//   2 or more blocks with a signal in week 2                     → 2+1
//   no signal, fitness (CTL) 70+, 2 blocks clean through week 3  → 4+1
//   otherwise                                                    → 3+1
// Only the length of the build streak changes: deep fatigue (TSB), load spikes (ACWR), illness, red readiness and
// trend warnings still make a week easier whatever the rhythm.
const RHY = { days: 84, hrv: 0.05, rhr: 3, sleep: 0.5, rpe: 1, comp: 0.5, minBlocks: 2, ctl4: 70 };
const RHY_TXT = { hrv: 'your HRV dropped', rhr: 'your resting heart rate rose', sleep: 'your sleep got shorter',
                  rpe: 'your key sessions felt harder', comp: 'you completed fewer key sessions' };
function _rhythm(c, S, acts, mon) {
  const pref = c._rhythmPref || 'auto';
  if (pref !== 'auto') return { n: pref === '2+1' ? 2 : 3, label: pref, source: 'manual', why: 'set in your settings', blocks: null, strained: null };
  const FB = _feedback(c), H = _healthIndex(c), ctl0 = (S.byDate[_addDays(mon, -1)] || S.s[0]).ctl;
  const W = [];
  for (let k = Math.round(RHY.days / 7); k >= 1; k--) {
    const m = _addDays(mon, -7 * k), p = S.byDate[_addDays(m, -1)], e = S.byDate[_addDays(m, 6)];
    const days = [...Array(7)].map((_, i) => _addDays(m, i));
    const avg = key => { const v = days.map(d => H[d] && H[d][key]).filter(x => x != null && x > 0); return v.length >= 3 ? _mean(v) : null; };
    const rp = acts.filter(a => a.kind === 'training' && a.date >= m && a.date <= days[6] && FB.rpe[a.id] != null && _classify(a, c).key).map(a => FB.rpe[a.id]);
    const cs = (c._compHist || []).filter(r => r.key && (r.date || r.plannedDate) >= m && (r.date || r.plannedDate) <= days[6]);
    W.push({ mon: m, dCtl: p && e ? e.ctl - p.ctl : null, hrv: avg('hrv'), rhr: avg('rhr'), sleep: avg('sleep'),
             rpe: rp.length ? _mean(rp) : null, comp: cs.length >= 2 ? cs.filter(r => r.status === 'completed').length / cs.length : null });
  }
  const runs = []; let cur = [];
  for (const w of W) { if (w.dCtl != null && w.dCtl >= 2) cur.push(w); else { if (cur.length) runs.push(cur); cur = []; } }
  if (cur.length) runs.push(cur);
  const sig = (a, b) => {
    const out = [], ok = k => a[k] != null && b[k] != null;
    const have = ['hrv', 'rhr', 'sleep', 'rpe', 'comp'].some(ok);
    if (ok('hrv') && (a.hrv - b.hrv) / a.hrv > RHY.hrv) out.push('hrv');
    if (ok('rhr') && b.rhr - a.rhr >= RHY.rhr) out.push('rhr');
    if (ok('sleep') && a.sleep - b.sleep >= RHY.sleep) out.push('sleep');
    if (ok('rpe') && b.rpe - a.rpe >= RHY.rpe) out.push('rpe');
    if (ok('comp') && a.comp - b.comp >= RHY.comp) out.push('comp');
    return have ? out : null;
  };
  const B = runs.filter(r => r.length >= 2).map(r => ({ s2: sig(r[0], r[1]), s3: r[2] ? sig(r[0], r[2]) : null })).filter(b => b.s2).slice(-3);
  const n = B.length, str = B.filter(b => b.s2.length);
  const lastN = x => x === n ? (n === 2 ? 'the last two' : `the last ${n}`) : `${x} of the last ${n}`;
  if (n < RHY.minBlocks)
    return { n: 3, label: '3+1', source: 'default', why: 'the default until there are two build blocks with readiness or RPE data', blocks: n, strained: str.length };
  if (str.length >= 2) {
    const cnt = {}; str.forEach(b => b.s2.forEach(k => { cnt[k] = (cnt[k] || 0) + 1; }));
    const top = Object.keys(RHY_TXT).filter(k => cnt[k]).sort((a, b) => cnt[b] - cnt[a])[0];
    return { n: 2, label: '2+1', source: 'auto', why: `${RHY_TXT[top]} in week 2 of ${lastN(str.length)} build blocks`, blocks: n, strained: str.length };
  }
  const clean3 = B.filter(b => b.s3 && !b.s3.length).length;
  if (!str.length && ctl0 >= RHY.ctl4 && clean3 >= 2)
    return { n: 4, label: '4+1', source: 'auto', why: `fitness ${ctl0.toFixed(0)} and no drop in readiness or RPE through week 3 of ${lastN(clean3)} build blocks`, blocks: n, strained: 0 };
  return { n: 3, label: '3+1', source: 'auto', why: str.length ? `only 1 of the last ${n === 2 ? 'two' : n} build blocks showed a drop in week 2`
                                                          : `your readiness and RPE held through week 2 of the last ${n === 2 ? 'two' : n} build blocks`, blocks: n, strained: str.length };
}

function _coachPlan(c, S, acts, weeks, d6) {
  const today = S.today, mon = _mondayOf(today);
  const days = [...Array(7)].map((_, i) => _addDays(mon, i));
  const FB = _feedback(c);
  const cap = days.map(d => FB.cap(d));
  const ill = days.map(d => FB.illness(d));
  // B82: indoor / outdoor per weekday; a long ride on a weekend stays outdoor unless you set the day to indoor
  const VN = _venueDays(c, acts, today);
  const vOf = (i, code) => !code || code === 'REST' || code === 'RACE' || c._sport === 'running' || _isRunCode(code) ? null
    : /^LONG/.test(code) && VN[i].source !== 'setting' && i >= 5 ? 'outdoor' : VN[i].venue;
  const isIll = i => ill[i] === 'neck' || ill[i] === 'body';
  const changes = [];
  const st = S.byDate[_addDays(mon, -1)];
  const ctl0 = st.ctl, tsb0 = st.ctl - st.atl;
  let a7 = 0, a28 = 0;
  let nB = 0;                                               // days you blocked (B59) among the last 28
  for (let i = 1; i <= 28; i++) {
    const d = _addDays(mon, -i), t = (S.byDate[d] || { tss: 0 }).tss; if (i <= 7) a7 += t; a28 += t;
    if (FB.blocked(d) || ['neck', 'body'].includes(FB.illness(d))) nB++;
  }
  // After a break you reported (blocked days, or days you were ill), the chronic load is the average of the days you could train: a holiday must not
  // make the first normal week look like a load spike (or the week before it like a safe one).
  const acwr0 = nB >= 3 ? (28 - nB >= 7 && a28 > 0 ? a7 / (a28 / (28 - nB) * 7) : 1) : a28 > 0 ? a7 / (a28 / 4) : 1;
  const past = weeks.filter(w => w.mon < mon).sort((a, b) => b.mon.localeCompare(a.mon));
  let builds = 0; for (const w of past) { if (w.dCtl != null && w.dCtl >= 2) builds++; else break; }
  // B81: the recovery rhythm (2+1, 3+1 or 4+1), chosen once per model from history (_rhythm); 3+1 without it
  const RH = c._rhythm || { n: 3, label: '3+1', source: 'default', why: 'the default' };

  let type;
  if (tsb0 < -25 || acwr0 > 1.5 || builds >= RH.n) type = 'recovery';
  // A projected week (B59) carries the planned fatigue of the build block, so the build goes on down to TSB −20 (the
  // Coach tab: −12, which also catches fatigue nobody planned), and up to ACWR 1.5: the ramp guard below holds its
  // load so the ratio stays in the safe band, instead of flipping the week to maintain.
  else if (c._proj ? tsb0 > -20 : tsb0 > -12 && acwr0 <= 1.3) type = 'build';
  else type = 'maintain';
  // Health check as of Monday: a clearly suppressed HRV trend makes the week one step easier.
  const Rw = _readiness(c, mon);
  let healthDowngrade = false;
  // (not on weak evidence: a low-confidence reading does not change the week)
  if (Rw.hasData && Rw.confidence !== 'low' && (Rw.level === 'r' || Rw.hrvState === 'r') && type !== 'recovery') {
    type = type === 'build' ? 'maintain' : 'recovery';
    healthDowngrade = true;
  }
  // Trend early warning (B45): HRV, resting HR and sleep drifting the wrong way together. Conservative:
  // only a build week becomes a maintain week (never stronger), and the note says so.
  const TRw = c._proj ? { warning: null } : _trends(c, mon);      // a projected week (B59) has no health data
  let trendDowngrade = false;
  if (TRw.warning && type === 'build' && !healthDowngrade) { type = 'maintain'; trendDowngrade = true; }
  // Being ill this week overrides the load logic: easy week, intervals only once you're back.
  const illToday = FB.illness(today);
  let illDowngrade = false;
  if ((illToday || ill.some(x => x === 'body') || ill.filter(x => x === 'neck').length >= 3) && type !== 'recovery') {
    type = 'recovery';
    illDowngrade = true;
  }
  // only the easy days after an illness this week (no symptoms): the week is the re-entry after being ill
  const illReentry = illDowngrade && !ill.some(x => x === 'neck' || x === 'body') && (illToday === 'return' || ill.includes('return'));
  // Races (B08): the season phase and the races around this week shape it. Safety rules stay on top:
  // illness and deep fatigue still win; A races win over B and C races.
  const EV = c._events || [], evOn = EV.length > 0, PH = c._phase || null;
  const ER = evOn ? _eventRoles(EV, days, ctl0) : { R: {}, dayEv: {} };
  let wp = null;
  if (evOn) {
    const sun = days[6];
    const aWeek = EV.find(e => e.prio === 'A' && e.date >= mon && e.date <= sun);
    const aNext = EV.find(e => e.prio === 'A' && e.date > sun && _span(sun, e.date) <= _taperDays(e));
    const aLast = EV.filter(e => e.prio === 'A' && e.date < mon).pop();
    if (aWeek) wp = { key: aWeek.date >= today ? 'race' : 'recovery', ev: aWeek };
    else if (aNext) wp = { key: 'taper', ev: aNext };
    else if (aLast && _span(aLast.date, today) <= _recDays(aLast, ctl0)) wp = { key: 'recovery', ev: aLast };
    else if (PH && ['base', 'build', 'peak'].includes(PH.key)) wp = { key: PH.key, ev: PH.ev };
    if (wp) {
      if (wp.key === 'race' || wp.key === 'taper') { if (!illDowngrade) type = 'taper'; }
      else if (wp.key === 'recovery') type = 'recovery';
      else if (wp.key === 'peak' && !illDowngrade && !healthDowngrade && !trendDowngrade && tsb0 >= -25 && acwr0 <= 1.5) type = 'peak';
    }
  }
  // Season plan inputs (B59): a week you marked easy becomes a recovery week (race and taper weeks stay); after a
  // break of 7 days or more (3 when ill) the next week is a re-entry week: at most a maintain week, one key session.
  const userEasy = FB.easyWeeks.has(mon) && ['build', 'maintain', 'peak'].includes(type);
  if (userEasy) type = 'recovery';
  const reentry = FB.blocks.filter(b => (b.days >= 7 || (b.reason === 'illness' && b.days >= 3)) &&
                                        b.to >= _addDays(mon, -7) && b.to < days[6]).pop() || null;
  const reentryOn = !!reentry && (type === 'build' || type === 'peak');
  if (reentryOn) type = 'maintain';
  const blockedN = days.filter(d => FB.blocked(d)).length;
  const emph = wp ? _emph(wp.ev, c._sport) : null;
  const dayName = d => _DNL[new Date(d + 'T12:00:00').getDay()];
  const evDay = d => (d >= mon && d <= days[6]) ? dayName(d) : (d < mon && d >= _addDays(mon, -7)) ? `last ${dayName(d)}`
                   : (d > days[6] && d <= _addDays(days[6], 7)) ? `next ${dayName(d)}` : _fmtDay(d);
  const why = [];
  why.push(`Start of week: fitness (CTL) ${ctl0.toFixed(0)}, form (TSB) ${_sgn(tsb0, 0)}, ACWR ${acwr0.toFixed(2)}` +
           (builds ? `, ${builds} build week${builds > 1 ? 's' : ''} in a row.` : '.'));
  if (type === 'recovery') {
    const r = [];
    if (builds >= RH.n) r.push(`${builds} build weeks in a row: time to absorb the work (${RH.label} rhythm: ${RH.why})`);
    if (tsb0 < -25) r.push(`form is deep (TSB ${tsb0.toFixed(0)})`);
    if (acwr0 > 1.5) r.push(`last week's load spiked (ACWR ${acwr0.toFixed(2)})`);
    if (userEasy && !illDowngrade) {
      why.push('**Recovery week**: you marked this week as easy. About 40% less load, no hard intervals, short openers only.');
    } else if (wp && wp.key === 'recovery' && !illDowngrade) {
      const n = _recDays(wp.ev, ctl0);
      why.push(`**Recovery week** after ${wp.ev.name} (${evDay(wp.ev.date)}): ${n} easy days first (expected race load ≈ ${wp.ev.tss} TSS against fitness ${ctl0.toFixed(0)}), no intervals until your legs have recovered.`);
    } else if (illDowngrade || !r.length) {
      const sev = illToday || (ill.includes('body') ? 'body' : 'neck');
      why.push(sev === 'body'
        ? '**Recovery week**: you reported fever or symptoms below the neck. Rest completely until you feel well again, then ease back in.'
        : sev === 'neck'
        ? '**Recovery week**: you reported cold symptoms above the neck. Easy riding at most until you feel well again; no intervals, no core.'
        : "**Recovery week**: you're getting back from being ill. A few easy days first; intervals return once your body has caught up.");
    } else {
      why.push(`**Recovery week**: ${r.join(', ')}. About 40% less load, no hard intervals, short openers only.`);
    }
  } else if (type === 'build' && wp && wp.key === 'build') {
    why.push(`**Build week**: you start fresh enough and the recent load is in the safe band, so this week adds about +4 fitness points. Focus for ${wp.ev.name}: ${emph.text}.`);
  } else if (type === 'build') {
    why.push(`**Build week**: you start fresh enough and the recent load is in the safe band, so this week adds about +3 fitness points.`);
  } else if (type === 'peak') {
    why.push(`**Peak week**: race-like quality for ${wp.ev.name} (${emph.text}) at a steady load (about +1 fitness point)${builds >= RH.n ? `; no extra recovery week after ${builds} build weeks, because the taper starting ${_fmtDay(_addDays(wp.ev.date, -_taperDays(wp.ev)))} does that job` : ''}.`);
  } else if (type === 'taper') {
    why.push(wp.key === 'race'
      ? `**Race week**: ${wp.ev.name} on ${evDay(wp.ev.date)}. Volume down by about half while the intensity stays: one short, sharp session, a rest day two days before and an opener the day before.`
      : `**Taper week**: ${wp.ev.name} on ${_fmtDay(wp.ev.date)}. Volume about 30% lower while the intensity stays (short versions of the key sessions), no long ride.`);
  } else {
    why.push(reentryOn
      ? `**Re-entry week** after your ${reentry.days}-day break (${BLOCK_LABEL[reentry.reason].toLowerCase()}, ${_fmtDay(reentry.from, 'dm')}–${_fmtDay(reentry.to, 'dm')}): hold the load at about your current fitness with one key session. The build continues next week.`
      : healthDowngrade
      ? `**Maintain week**: the training load alone would allow a build, but your recovery markers on Monday were low: ${Rw.summary.replace(/\.$/, '')}. Hold the load steady this week.`
      : trendDowngrade
      ? `**Maintain week**: the training load alone would allow a build, but your recovery trends have drifted the wrong way together. Hold the load steady this week.`
      : `**Maintain week**: some fatigue is on board (TSB ${tsb0.toFixed(0)}${acwr0 > 1.3 ? `, ACWR ${acwr0.toFixed(2)}` : ''}). Hold the load steady and keep the quality.`);
  }
  if (TRw.warning && ['build', 'maintain', 'recovery'].includes(type)) why.push(`Trend warning: ${TRw.warning.text}`);
  if (trendDowngrade && type === 'maintain') changes.push('Held at a maintain week instead of a build week: HRV, resting heart rate or sleep have drifted the wrong way together (see Trends).');
  if (healthDowngrade && type === 'recovery') why.push(`Recovery markers on Monday were low as well: ${Rw.summary.replace(/\.$/, '')}.`);
  if (PH && PH.key !== 'recovery')
    why.push(`Season: **${PH.label}**, ${PH.daysToRace === 0 ? 'race day' : `${PH.weeksToRace} week${PH.weeksToRace === 1 ? '' : 's'} to`} ${PH.ev.name} (A race, ${_fmtDay(PH.ev.date)}).` +
             (PH.key === 'base' ? ' Aerobic base first: steady endurance volume and long rides; race-specific work starts about 10 weeks out.' : ''));
  else if (PH && PH.next) why.push(`Next A race: ${PH.next.name} on ${_fmtDay(PH.next.date)}.`);
  if (evOn && c._runFocus) why.push('Your A race is a run: targets by heart rate. Run at least two of the endurance days (same heart-rate zones; your running threshold HR is usually 5–10 bpm higher than on the bike).');
  for (const i of Object.keys(ER.dayEv)) for (const { e, m } of ER.dayEv[i]) {
    if (e.prio === 'A' || days[i] < today) continue;
    const wd = evDay(e.date);
    if (m.mode === 'easy') why.push(`${e.name} (${e.prio} race, ${wd}) is ${m.g >= 0 ? `${m.g} day${m.g === 1 ? '' : 's'} before` : `${-m.g} day${m.g === -1 ? '' : 's'} after`} your A race ${m.a.name}: ride it easy or skip it, the A race comes first.`);
    else if (m.mode === 'taper') why.push(`${e.name} (${e.prio} race, ${wd}) falls into the taper for ${m.a.name}: it is the last hard effort, with one easy day after.`);
    else if (e.prio === 'B') { const n = _recDays(e, ctl0); why.push(`${e.name} (B race, ${wd}): ${_miniTaper(e)} lighter days with an opener before it, ${n} easy day${n === 1 ? '' : 's'} after.`); }
    else why.push(`${e.name} (C race, ${wd}) counts as a hard training day: no taper, no intervals the day before or after.`);
  }
  const commuteWk = past.slice(0, 4).reduce((x, w) => x + w.tssCommute, 0) / Math.max(1, Math.min(4, past.length));
  let target = Math.max(3.5 * ctl0, 7 * (ctl0 + 6 * ({ build: 3, maintain: 0, recovery: -4 }[type] || 0)));
  const raceTssWk = Object.keys(ER.R).filter(i => ER.R[i].role === 'race' && days[i] >= today)
    .reduce((x, i) => x + _raceSess(c, ER.R[i].ev, ER.R[i].m && ER.R[i].m.mode).tss, 0);
  if (type === 'taper') target = 7 * ctl0 * (wp.key === 'race' ? 0.5 : 0.7) + raceTssWk;
  else if (type === 'peak') target = Math.max(3.5 * ctl0, 7 * (ctl0 + 6 * 1));
  else if (type === 'build' && wp && wp.key === 'build') target = Math.max(3.5 * ctl0, 7 * (ctl0 + 6 * 4));
  // blocked days (B59) are not made up on the other days: the target shrinks with the days left (races stay)
  if (blockedN) {
    target = (target - raceTssWk) * (7 - blockedN) / 7 + raceTssWk;
    why.push(`${blockedN} day${blockedN === 1 ? '' : 's'} blocked this week (${[...new Set(days.map(d => FB.blocked(d)).filter(Boolean).map(b => BLOCK_LABEL[b.reason].toLowerCase()))].join(', ')}): ` +
             `the target is scaled to the ${7 - blockedN} day${blockedN === 6 ? '' : 's'} left, nothing is made up later.`);
  }
  // Ramp guard for projected weeks (B59): a build week may not lift next Monday's load ratio (ACWR, counted as above
  // over the days you could train) past 1.25, so the following week can build again instead of flipping to maintain.
  // Floor: 3.5 × CTL, the engine's minimum. (The Coach tab checks ACWR only at the start of the week.)
  let rampCapped = false;
  if (c._proj && (type === 'build' || type === 'peak')) {
    let A = 0, D = 7;                                         // the last 21 days you could train + this week
    for (let i = 1; i <= 21; i++) {
      const d = _addDays(mon, -i);
      if (FB.blocked(d) || ['neck', 'body'].includes(FB.illness(d))) continue;
      A += (S.byDate[d] || { tss: 0 }).tss; D++;
    }
    const R = 1.25, k = R * 7 / D;                            // target ≤ k × (A + target)
    const capT = k < 1 ? Math.max(7 * ctl0, k * A / (1 - k)) : Infinity;
    if (target > capT) { target = capT; rampCapped = true; why.push('Load held so it rises gradually from your recent weeks (load ratio at most 1.25).'); }
  }
  let trainTarget = Math.max(0, target - commuteWk);

  // Training style (B80, _styleKeys): balanced is the pre-B80 rule
  const STY = c._style || 'balanced';
  let keys = type === 'recovery' ? [] : _styleKeys(STY, d6);
  const evKeys = !!(emph && type !== 'recovery' && ['build', 'peak', 'taper', 'race'].includes(wp.key) && (type !== 'maintain' || wp.key === 'build'));
  if (evKeys) {
    const k = emph[wp.key === 'build' ? 'build' : 'peak'] || keys;
    keys = wp.key === 'race' ? [k[1]] : [...k];
    if (STY === 'polarised') keys = keys.map((x, i) => x !== 'SST' ? x : keys.includes('THR') || keys.slice(0, i).includes('THR') ? 'VO2' : 'THR');
  }
  if (reentryOn) keys = [keys.includes('SST') ? 'SST' : 'THR'];      // re-entry: one key session, no VO2max yet
  // Time-crunched (B80): build and maintain weeks (not a re-entry week); a build week gets a third key session
  const crunchOn = !!c._crunch && (type === 'build' || type === 'maintain') && !reentryOn;
  if (crunchOn && type === 'build' && keys.length === 2) {
    const third = (STY === 'polarised' ? ['AN'] : STY === 'sweetspot' ? ['THR', 'VO2'] : ['SST', 'THR']).find(k => !keys.includes(k));
    if (third) keys.push(third);
  }
  // Gravel and durability (B78): an A race on gravel, or any event of 4 h or more, puts one gravel session in the second
  // key slot of build and peak weeks, and the long ride gets late efforts scaled to the race length. With weak fatigue
  // resistance (durability a / r) the gravel slot comes first and the rotation weights its surge formats up.
  const grvEv = wp && ['build', 'peak'].includes(wp.key) && !['run', 'tt', 'trail', 'triathlon', 'duathlon'].includes(wp.ev.sport) && (wp.ev.sport === 'gravel' || wp.ev.hours >= 4) ? wp.ev : null;
  const DU = c._durab && c._durab.ready ? c._durab : null;
  c._grvOn = !!(grvEv && evKeys && !reentryOn && keys.length);
  c._lateRace = null;
  if (c._grvOn) {
    const weak = !!(DU && DU.level !== 'g');
    keys = weak ? ['GRV', keys[0]] : [keys[0], 'GRV'];
    c._lateRace = _lateFor(grvEv.hours);
    const L = c._lateRace, ht = Number.isInteger(grvEv.hours) ? `${grvEv.hours} h` : _fmtH(Math.round(grvEv.hours * 60) * 60);
    why.push(`For your ${ht} ${EV_LABEL[grvEv.sport]}: surges and late efforts build fatigue resistance. One gravel session a week, and ${L.reps} × ${L.on} min sweet spot in the last hour of the long ride.` +
             (weak ? ` Your fatigue resistance is ${DU.level === 'r' ? 'low' : 'fair'} (after 2000 kJ you hold ${DU.pct20After2000 != null ? DU.pct20After2000 : DU.pct5After2000}% of your best ${DU.pct20After2000 != null ? '20' : '5'}-min power), so surges and the long ride's late efforts come first.` : ''));
  }
  if (d6.low != null) {
    const tg = STYLE_TARGET[STY].map(x => Math.round(x * 100));
    const mix = `Your last 6 weeks: ${_pct(d6.low)} easy, ${_pct(d6.mid)} Z3, ${_pct(d6.high)} Z4+ (target about ${tg.join(' / ')}).`;
    const cap = c._sport === 'running' && c._rt ? `${Math.round(c._rt.lthr * 0.89)} bpm` : c._hr ? `${Math.round(_lthr(c) * 0.89)} bpm` : `${Math.round(c.ftp * 0.75)} W / ${Math.round(_lthr(c) * 0.89)} bpm`;
    const unstr = d6.unstructured > 0.35
      ? ` ${_pct(d6.unstructured)} of your Z4+ time came from unstructured outdoor riding (surges, climbs, group pace), not from planned intervals.` : '';
    if (d6.mid > (STY === 'sweetspot' ? 0.30 : 0.20)) why.push(`${mix} That is a lot of grey-zone riding. Keep endurance days strictly below ${cap} and put the intensity into the key sessions.${unstr}`);
    else if (d6.high > 0.15 && d6.low < 0.75) why.push(`${mix} Too much hard riding for the volume.${unstr} The weekend ride is planned as true Z2: stay below ${cap}, even on climbs and in a group.`);
    else if (d6.high < 0.08) why.push(`${mix} Little high-intensity work, so this week includes ${evKeys && !keys.includes('VO2') ? 'race-specific intervals' : 'a VO2max session'}.`);
    else if (d6.low >= 0.75) why.push(`${mix} Good balance; keep it.`);
    else why.push(`${mix} The easy share is a little low: keep endurance days below ${cap}.`);
  }

  const styleTxt = keys.length && ['build', 'maintain', 'peak'].includes(type) ? _styleLine(STY, crunchOn, keys.length) : '';
  if (styleTxt) why.push(styleTxt);

  const wk = acts.filter(a => a.date >= mon && a.date <= days[6]);
  const doneTrain = wk.filter(a => a.kind === 'training');
  const doneTss = wk.reduce((x, a) => x + a.tss, 0);
  const doneTrainTss = doneTrain.reduce((x, a) => x + a.tss, 0);
  const KMAP = { 'VO2max / intervals': 'VO2', 'Threshold / sweet spot': 'THR', 'Hard mixed ride': 'VO2', 'Hard ride': 'THR' };
  const hardIdx = new Set();
  days.forEach((d, i) => {
    const t = doneTrain.filter(a => a.date === d);
    if (t.some(a => _classify(a, c).key) || t.reduce((x, a) => x + a.tss, 0) >= 1.8 * ctl0) hardIdx.add(i);
  });
  doneTrain.forEach(a => {
    const k = KMAP[_classify(a, c).type];
    if (!k || !keys.length) return;
    let j = keys.indexOf(k);
    if (j < 0 && (k === 'SST' || k === 'THR')) j = keys.findIndex(x => x === 'THR' || x === 'SST');
    if (j < 0) j = keys.length - 1;
    keys.splice(j, 1);
  });

  // B85 both mode: the key sessions split between the sports (a run race puts the run first; a third key is a ride)
  const SP = c._sport || 'cycling', runEvW = !!(wp && RUN_EV.includes(wp.ev.sport));
  // B85 follow-up: in both mode a replaced run becomes an easy run (or rest), not a bike session, when you ran in the last 6 weeks
  const recFor = cur => SP === 'both' && c._runHist && _isRunCode(cur || '') ? 'RECR' : 'REC';
  const isRec = x => x === 'REC' || x === 'RECR';
  if (SP === 'both' && keys.length) {
    const ri = keys.length === 1 ? (runEvW ? 0 : -1) : runEvW ? 0 : 1;
    if (ri >= 0) keys[ri] = RUN_OF[keys[ri]];
  }
  if (SP === 'running' && c._load && c._load.run.ctl < 10 && keys.length > 1) {
    keys = keys.slice(0, 1);
    why.push('New to running (run fitness under 10): one key run a week until bones and tendons are used to the impact.');
  }
  if (SP === 'running') why.push('Running focus: run-only week, two key runs and a long run, easy runs in between. Hard days never back to back.');
  else if (SP === 'both') why.push('Bike and run: one load budget for both sports, one key session each, and never two hard days in a row, whatever the sport.');
  // FTP test (B09): low confidence in the estimate, and nothing (race, taper, illness) in the way
  const FI = c._ftpInfo;
  c._ftpTest = false;
  let testWhy = null, testSkip = null;
  if (FI && FI.source === 'auto' && FI.confidence === 'low' && c.ftp && SP !== 'running') {
    const blk = _testBlock(c, mon, today, type, wp, ill.concat([illToday]));
    if (blk) testSkip = blk;
    else if (keys.includes('THR')) {
      c._ftpTest = true;
      testWhy = `**FTP test** instead of the threshold intervals: your last hard effort was ${FI.ageText}, ` +
                `so your FTP of ${FI.ftp} W is a guess and all power targets depend on it. A 20-minute test gives a real number.`;
    }
  }
  let T = type === 'recovery' ? ['REST', 'OPEN', 'END60', 'REST', 'REC', 'END120', 'END60']
          : type === 'build'    ? ['REST', 'K', 'END75', 'K', 'REC', 'LONG180', 'END90']
          :                       ['REST', 'K', 'END60', 'K', 'REST', 'LONG150', 'END60'];
  if (type === 'taper') T = ['REST', 'K', 'END60', 'K', 'REC', 'END120', 'END60'];
  else if (type === 'peak') {
    const h = wp.ev.hours, simLong = emph.long && h >= 3;
    T = ['REST', 'K', 'END75', 'K', 'REC', simLong ? `LONG${Math.min(300, Math.max(180, Math.round(h * 60 * 0.8 / 30) * 30))}` : wp.ev.sport === 'tt' ? 'LONG150' : 'LONG180', 'END60'];
  } else if (type === 'build' && wp && wp.key === 'build' && emph.long && wp.ev.hours >= 4) T = ['REST', 'K', 'END75', 'K', 'REC', 'LONG210', 'END90'];
  // B85 both mode: an easy run midweek and a long run the day after the long ride (an easy run in recovery and taper weeks)
  if (SP === 'both') {
    T = T.slice();
    if (/^END/.test(T[2])) T[2] = `ENDR${type === 'recovery' ? 30 : 40}`;
    T[6] = /^LONG/.test(T[5]) ? `LONGR${type === 'maintain' ? 60 : 75}` : 'ENDR40';
  }
  // time-crunched (B80): a 2 h long ride, no recovery spins; a build week puts its three key days around the long ride
  if (crunchOn && type === 'maintain') T = ['REST', 'K', 'END60', 'K', 'REST', 'LONG120', 'REST'];
  if (crunchOn && type === 'build') T = _crunchT(FB.longDay != null ? FB.longDay - 1 : 6);
  else if (FB.longDay != null) T = _tmpl(T, FB.longDay - 1);  // your long-ride day (B59)
  const todayIdx = days.indexOf(today);
  const firstPlan = doneTrain.some(a => a.date === today) ? todayIdx + 1 : todayIdx;
  const slots = days.map((d, i) => i >= firstPlan ? (T[i] === 'K' ? 'END60' : T[i]) : null);
  const adj = {};
  const add = (i, t) => { adj[i] = adj[i] ? `${adj[i]} ${t}` : t; };
  // Progression levels (B76): this week's level per family from history (c._prog); a fresh week (TSB +5 or more)
  // goes half a level up. A race-focused long ride keeps its race simulation instead of the ladder's late efforts.
  const PG = c._progMon || c._prog || null, freshWk = tsb0 >= 5 && ['build', 'maintain', 'peak'].includes(type);
  c._lvl = PG ? Object.fromEntries(PROG_FAMS.map(f => [f, Math.min(10, PG[f].level + (freshWk && f !== 'LONG' ? 0.5 : 0))])) : null;
  c._noLate = !!(emph && emph.long && (type === 'peak' || (wp.key === 'build' && type !== 'recovery'))) || STY === 'polarised';   // B80: polarised = no tempo
  // Session formats (variety): this week's format per family from the rotation; a second session of a family in the
  // same week takes c._fmt2. Taper and race weeks keep the classic format.
  c._fmt = {}; c._fmt2 = {}; c._fmtWhy = {}; c._fmtK = {}; c._fmtK2 = {};
  if (!c._fmtSig) _fmtSetup(c, today);
  for (const f of FMT_FAMS) {
    if ((f === 'AN' || f === 'GRV') && !keys.includes(f)) continue;   // only in weeks with such a session (their pools build on first use)
    const P = c._fmtPin !== undefined ? c._fmtPin : c._progPin ? true : null;   // tests only: fixed formats (pinned levels = the classic formats)
    const pin = P ? (P === true ? FMT_CLASSIC : { ...FMT_CLASSIC, ...P })[f] : null;
    // taper week: the rotation already gave the classic format with a free slot (same race calendar); if not, slot 0
    const li = _progIdx(f, Math.max(1, c._lvl && c._lvl[f] != null ? c._lvl[f] : PROG_DEFAULT[f]));
    const r = pin ? { f: pin, k: 0, alt: pin, k2: 0, why: 'rot' } : _fmtWeek(c, f, mon, li);
    const x = type === 'taper' && !pin && r.f !== FMT_CLASSIC[f] ? { ...r, f: FMT_CLASSIC[f], why: 'taper' } : r;
    c._fmt[f] = x.f; c._fmt2[f] = x.alt; c._fmtWhy[f] = x.why; c._fmtK[f] = x.k; c._fmtK2[f] = x.k2;
  }
  // B91 run formats: the same rotation per run family, on the run level as of Monday (c._lvlRunW); its own state, so a
  // week with bike and run key sessions (both mode) rotates each sport on its own. Tests pin formats with c._rfmtPin.
  c._lvlRunW = c._lvlRunMon || c._lvlRun || null;
  c._rfmt = {}; c._rfmt2 = {}; c._rfmtWhy = {}; c._rfmtK = {}; c._rfmtK2 = {};
  const LVW = { [mon]: c._lvlRunW };                       // run levels by Monday (this week: as planned)
  for (const f of RUN_FMT_FAMS) {
    const P = c._rfmtPin !== undefined ? c._rfmtPin : null;
    const pin = P ? (P === true ? RFMT_CLASSIC : { ...RFMT_CLASSIC, ...P })[f] : null;
    const r = pin ? { f: pin, k: 0, alt: pin, k2: 0, why: 'rot' } : _rfmtWeek(c, acts, f, mon, 8, LVW);
    const x = type === 'taper' && !pin && r.f !== RFMT_CLASSIC[f] ? { ...r, f: RFMT_CLASSIC[f], why: 'taper' } : r;
    c._rfmt[f] = x.f; c._rfmt2[f] = x.alt; c._rfmtWhy[f] = x.why; c._rfmtK[f] = x.k; c._rfmtK2[f] = x.k2;
  }
  // How did the last key sessions feel? (newest rating per kind, last 3 weeks)
  c._kf = {};
  const rated = {};
  const KTYPE = { 'VO2max / intervals': 'VO2', 'Threshold / sweet spot': 'THR', 'Hard ride': 'THR' };
  acts.filter(a => a.kind === 'training' && a.date >= _addDays(today, -21) && FB.rpe[a.id] != null)
      .sort((x, y) => x.date.localeCompare(y.date))
      .forEach(a => {
        const k = KTYPE[_classify(a, c).type];
        if (!k) return;
        const v = FB.rpe[a.id];
        const f = { 1: 1.03, 2: 1.02, 3: 1, 4: 1, 5: 0.97 }[v] || 1;
        c._kf[k] = f; if (k === 'THR') c._kf.SST = f;
        rated[k] = { a, v }; if (k === 'THR') rated.SST = rated[k];
      });
  // Planned vs done (B07): a session that fell short keeps or lowers the targets (never above what the rating says)
  const CR = _compReact(c, today);
  for (const k of ['VO2', 'THR']) {
    const r = CR.fam[k];
    if (!r || r.f == null) continue;
    const f = Math.min(c._kf[k] != null ? c._kf[k] : 1, r.f);
    c._kf[k] = f; if (k === 'THR') c._kf.SST = f;
  }
  let easyNoted = false;
  // Race days and the days around them (taper, opener, recovery) are fixed; key sessions and the
  // long ride are planned around them. Each fixed day says why.
  const locked = [], shortDays = new Set(), raceS = {}, rnote = {}, offTxt = {};
  const offWhy = i => { const b = FB.blocked(days[i]); return b ? BLOCK_WHY[b.reason] : FB.skips.has(days[i]) ? 'skipped' : 'no time'; };
  const role = i => (i >= 0 && i < 7 && ER.R[i]) || null;
  const radd = (i, t) => { rnote[i] = t; };                 // the race note of a fixed day; dropped if illness or time change the day
  for (let i = firstPlan; i < 7 && evOn; i++) {
    const r = role(i);
    if (r) {
      const e = r.ev, rd = evDay(e.date), me = dayName(days[i]);
      locked[i] = true;
      if (r.role === 'race') {
        slots[i] = 'RACE'; raceS[i] = _raceSess(c, e, r.m && r.m.mode);
        if (e.prio !== 'A' && r.m.mode !== 'easy' && keys.length) {       // a B or C race is this week's hard session
          const j = keys.indexOf(EV_EMPH[e.sport].tkey); keys.splice(j >= 0 ? j : keys.length - 1, 1);
        }
      }
      else if (r.role === 'opener') { slots[i] = 'PRE'; radd(i, `${me} is short with a few openers because of ${rd}'s race: sharp legs, no fatigue.`); }
      else if (r.role === 'rest') { slots[i] = 'REST'; radd(i, r.post ? `Rest day after ${rd}'s race.` : `${me} is a rest day: ${rd}'s race comes first.`); }
      else if (r.role === 'easy') { slots[i] = `END${r.min}`; radd(i, `${me} is short and easy because of ${rd}'s race.`); }
      else if (r.role === 'recovery') { slots[i] = r.k <= 2 ? 'REC' : 'END60'; radd(i, `Recovery after ${rd}'s race (easy day ${r.k} of ${r.n}): no intervals.`); }
      else if (r.role === 'tkey') {
        const k = EV_EMPH[e.sport].tkey, j = keys.indexOf(k);
        slots[i] = k; shortDays.add(i);
        if (j >= 0) keys.splice(j, 1);
        radd(i, `Short and sharp: the intensity stays while the volume drops for ${rd}'s race.`);
      }
    }
    for (const { e, m } of ER.dayEv[i] || []) {
      if (e.prio === 'A') continue;
      if (m.mode === 'easy') add(i, `${e.name} is too close to your A race (${m.a.name}): ride it easy or skip it.`);
      else if (m.mode === 'taper') add(i, `${e.name} is the last hard effort of your taper for ${m.a.name}.`);
      else if (e.prio === 'C') add(i, `${e.name} (C race) is this week's hard day: race it as training, no taper.`);
    }
  }
  // Illness and "no time" come first: those days can't hold a planned session.
  for (let i = firstPlan; i < 7; i++) {
    if (ill[i] === 'body') {
      if (slots[i] === 'RACE') add(i, `No racing with fever or chest symptoms: skip ${raceS[i].name}.`);
      delete rnote[i]; slots[i] = 'REST'; add(i, 'Unwell: rest. With fever or chest symptoms, no training at all.');
    }
    else if (ill[i] === 'neck') {
      if (slots[i] === 'RACE') add(i, 'Cold symptoms: only start if they stay above the neck and you feel fine on race morning; otherwise ride easy or skip it.');
      else { const rr = _isRunCode(slots[i] || '') && recFor(slots[i]) === 'RECR'; if (slots[i] !== 'REST') slots[i] = recFor(slots[i]); delete rnote[i]; add(i, `Cold symptoms: ${rr ? 'an easy jog' : 'an easy spin'} at most. Stop if you feel worse.`); }
    }
    else if (ill[i] === 'return') {
      if (/^LONG/.test(slots[i])) slots[i] = 'END90';
      else if (_KEYC.includes(slots[i])) { slots[i] = 'END60'; delete rnote[i]; }
      add(i, 'Getting back after being ill: keep it easy today.');
    }
    const bl = FB.blocked(days[i]), sk = !bl && FB.skips.has(days[i]);
    if (cap[i] === 0 && slots[i] === 'RACE' && bl)
      add(i, `${raceS[i].name} falls inside your ${bl.reason === 'other' ? 'blocked days' : BLOCK_LABEL[bl.reason].toLowerCase() + ' block'}: races stay in the plan. Remove the race if you won't start.`);
    if (cap[i] === 0 && slots[i] !== 'RACE') {
      if (slots[i] !== 'REST') delete rnote[i];
      if (bl) { delete rnote[i]; add(i, `${BLOCK_LABEL[bl.reason]} (${_fmtDay(bl.from, 'dm')}–${_fmtDay(bl.to, 'dm')}): no training planned.`); offTxt[i] = `${BLOCK_LABEL[bl.reason]}: no training planned.`; }
      else if (sk) { if (slots[i] !== 'REST') { add(i, 'Skipped as you asked: rest day.'); changes.push(`${_fmtDay(days[i])}: skipped as you asked.`); } offTxt[i] = 'Skipped as you asked: rest day.'; }
      else if (slots[i] !== 'REST') { add(i, 'You have no time today: rest day.'); changes.push(`${_fmtDay(days[i])}: no time, so it's a rest day.`); }
      slots[i] = 'REST';
    }
  }
  for (let i = firstPlan + 1; i < 7 && evOn; i++) {         // no time on the opener day: open the day before
    const r = role(i);
    if (!r || r.role !== 'opener' || cap[i] !== 0 || ill[i]) continue;
    const j = i - 1;
    if (locked[j] && slots[j] === 'REST' && cap[j] !== 0 && !ill[j] && role(j) && !role(j).post) {
      slots[j] = 'PRE'; delete rnote[j];
      add(j, `Opener moved here: no time on ${dayName(days[i])}. Still fine two days before the race.`);
      changes.push(`Opener moved to ${_fmtDay(days[j])} (no time on ${_fmtDay(days[i])}).`);
    }
  }
  const keyMin = k => _sess(c, k, 1, 1, true).dur;
  const keyOk = (i, k) => !ill[i] && !locked[i] && (cap[i] == null || cap[i] >= keyMin(k));
  const blockedK = [];
  for (let i = firstPlan; i < 7; i++) if (T[i] === 'K' && !locked[i] && !keyOk(i, 'VO2')) blockedK.push(i);
  const isRace = i => slots[i] === 'RACE' && raceS[i] && raceS[i].zi === 4;
  const isHard = i => hardIdx.has(i) || _KEYC.includes(slots[i]) || isRace(i);
  const bigIdx = new Set(days.map((d, i) => doneTrain.filter(a => a.date === d).reduce((x, a) => x + a.tss, 0) >= 1.8 * ctl0 ? i : -1));
  const isBig = i => bigIdx.has(i) || /^LONG/.test(slots[i] || '') || isRace(i);
  // Where can key session k go (days in 'order')? An easy day that isn't next to another hard day,
  // or the long ride's day, with the long ride moved to a later day that has the time. Long after
  // intervals is a classic weekend block; intervals the day after a long ride are not.
  const placeKey = (k, order) => {
    const j = order.find(i => /^(END|REC)/.test(slots[i]) && keyOk(i, k) && !isHard(i - 1) && !isHard(i + 1) && !isBig(i - 1));
    if (j !== undefined) return { j };
    for (const i of order) {
      if (!/^LONG/.test(slots[i] || '') || !keyOk(i, k) || isHard(i - 1) || isBig(i - 1)) continue;
      const m = [...Array(7).keys()].find(x => x > i && /^END/.test(slots[x]) && !ill[x] && !locked[x] && (cap[x] == null || cap[x] >= 150) &&
                                              !isHard(x + 1));
      if (m === undefined) continue;
      slots[m] = slots[i];
      add(m, `Long ride moved here to make room for the ${_lc(_sess(c, k).name)} on ${_fmtDay(days[i])}.`);
      changes.push(`Long ride moved to ${_fmtDay(days[m])} to make room for the ${_lc(_sess(c, k).name)}.`);
      return { j: i, long: m };
    }
    return null;
  };
  const longIdx = () => [...Array(7).keys()].find(i => i >= firstPlan && /^LONG/.test(slots[i] || '') && !ill[i]);
  // The long ride needs time: move it to a day that has it.
  for (let i = firstPlan; i < 7; i++) {
    if (!/^LONG/.test(slots[i]) || cap[i] == null || cap[i] >= 120) continue;
    const j = [...Array(7).keys()].find(x => x >= firstPlan && x !== i && /^END/.test(slots[x]) && !ill[x] && !locked[x] &&
                                         (cap[x] == null || cap[x] >= 150) && !isHard(x - 1) && !isHard(x + 1));
    if (j !== undefined) {
      [slots[i], slots[j]] = [slots[j], slots[i]];
      const why = cap[i] === 0 ? offWhy(i) : `only ${cap[i]} min`;
      add(j, `Long ride moved here: ${why} on ${_fmtDay(days[i])}.`);
      changes.push(`Long ride moved to ${_fmtDay(days[j])} (${why} on ${_fmtDay(days[i])}).`);
    }
  }

  const notes = [];
  for (const k of [...keys]) {
    const pref = [];
    for (let i = firstPlan; i < 7; i++) if (T[i] === 'K') pref.push(i);
    for (let i = firstPlan; i < 7; i++) if (T[i] !== 'K') pref.push(i);
    const pk = placeKey(k, pref), j = pk ? pk.j : undefined;
    if (j !== undefined) {
      slots[j] = k; keys.splice(keys.indexOf(k), 1);
      if (T[j] !== 'K' && blockedK.length) {
        const b = blockedK[0], why = ill[b] ? 'you were unwell' : cap[b] === 0 ? offWhy(b) : `only ${cap[b]} min`;
        add(j, `Moved here: ${why} on ${_fmtDay(days[b])}.`);
        changes.push(`${_sess(c, k).name} moved to ${_fmtDay(days[j])} (${why} on ${_fmtDay(days[b])}).`);
      }
    }
  }
  if (keys.length) {
    const ks = keys.map(k => _sess(c, k).name).join(' and ');
    if (ill.slice(firstPlan).some(x => x)) notes.push(`No ${ks} while you're unwell or getting back. It returns next week.`);
    else {
      const L = longIdx();
      notes.push((blockedK.length ? `The ${ks} didn't fit around your available time without stacking hard days.`
                                  : `No room left for the ${ks} without stacking hard days.`) +
                 (L !== undefined ? ` If you feel good, put a short version into the long ride on ${_fmtDay(days[L])}: after a 30-min warm-up, 3 × 4 min hard with 4 min easy, then ride the rest in Z2.`
                                  : ` Don't cram it in; next week's plan starts fresh.`));
    }
  }
  // Your moves (B59, feedback move): the session swaps with the one on the target day, when the week stays safe:
  // no two hard days in a row, no intervals the day after a long ride, no hard session the day before an A or B
  // race, race days and the days around them fixed, the day must have the time. Otherwise the nearest day that
  // works (with a note), or it stays where it was (with a note).
  const userMoves = [];
  const hardS = (sl, x) => x >= 0 && x < 7 && (x < firstPlan ? hardIdx.has(x) : _KEYC.includes(sl[x]) || (sl[x] === 'RACE' && raceS[x] && raceS[x].zi === 4));
  const bigS = (sl, x) => x >= 0 && x < 7 && (x < firstPlan ? bigIdx.has(x) : /^LONG/.test(sl[x] || '') || (sl[x] === 'RACE' && raceS[x] && raceS[x].zi === 4));
  const slotName = x => slots[x] === 'RACE' ? raceS[x].name : _sess(c, slots[x]).name;
  const moveWhy = (i, j) => {
    if (j < firstPlan) return 'that day has passed';
    if (locked[j] || slots[j] === 'RACE') return 'race days and the days around a race are fixed';
    const need = _sess(c, slots[i]).dur || 0;
    if (ill[j] && slots[i] !== 'REST') return 'you are unwell that day';
    if (need && cap[j] === 0) return offWhy(j) === 'no time' ? 'no time that day' : offWhy(j) === 'skipped' ? 'you skipped that day' : `that day is blocked (${offWhy(j)})`;
    if (need && cap[j] != null && cap[j] < need) return `only ${cap[j]} min that day`;
    const sl = slots.slice(); [sl[i], sl[j]] = [sl[j], sl[i]];
    for (const x of [i - 1, i, j - 1, j]) if (hardS(sl, x) && hardS(sl, x + 1)) return 'it would put two hard days in a row';
    for (const x of [i, j]) {
      if (_KEYC.includes(sl[x]) && bigS(sl, x - 1)) return 'intervals never go the day after a long ride';
      const n = role(x + 1);
      if (hardS(sl, x) && n && n.role === 'race' && n.ev.prio !== 'C') return 'a hard session never goes the day before a race';
    }
    return null;
  };
  for (const mv of FB.moves) {
    const i = days.indexOf(mv.from);
    if (i < 0 || i < firstPlan || !slots[i]) continue;          // another week, or already past
    const name = slotName(i), j0 = days.indexOf(mv.to);
    const res = { id: mv.id, from: mv.from, to: mv.to, at: null, ok: false, note: null };
    let why0 = j0 < 0 ? 'sessions move within their week only' : locked[i] || slots[i] === 'RACE' ? 'race days and the days around a race are fixed' : moveWhy(i, j0);
    let j = why0 ? undefined : j0;
    if (why0 && j0 >= 0 && !(locked[i] || slots[i] === 'RACE'))
      j = [...Array(7).keys()].filter(x => x !== i && x !== j0 && x >= firstPlan).sort((a, b) => Math.abs(a - j0) - Math.abs(b - j0) || a - b)
        .find(x => !moveWhy(i, x));
    if (j !== undefined) {
      const other = slots[j];
      [slots[i], slots[j]] = [slots[j], slots[i]];
      res.at = days[j]; res.ok = true;
      res.note = why0 ? `${name} moved to ${dayName(days[j])} instead of ${dayName(mv.to)}: ${why0}.`
                      : `${name} moved to ${dayName(days[j])} as you asked.`;
      add(j, res.note);
      if (other !== 'REST') add(i, `${_sess(c, other).name} moved here from ${dayName(days[j])} to make room.`);
      changes.push(res.note);
    } else {
      res.note = `${name} stays on ${dayName(mv.from)}, not moved to ${j0 >= 0 ? dayName(mv.to) : _fmtDay(mv.to)}: ${why0 || 'no other day works'}.`;
      add(i, res.note);
      changes.push(res.note);
    }
    userMoves.push(res);
  }
  // scale endurance volume so the week lands near the target
  const remain = trainTarget - doneTrainTss;
  let planned = 0, endT = 0, longT = 0;
  const isShort = i => shortDays.has(i) || (type === 'taper' && _KEYC.includes(slots[i]));
  for (let i = firstPlan; i < 7; i++) {
    if (slots[i] === 'RACE') { planned += raceS[i].tss; continue; }
    const s0 = _sess(c, slots[i], 1, 1, isShort(i), vOf(i, slots[i]));
    if (cap[i] != null && s0.dur > cap[i]) { planned += _fit(c, s0, cap[i], 1, 1).tss; continue; }   // fixed by your time
    planned += s0.tss;
    if (locked[i]) continue;                                                                          // fixed by a race
    if (/^END/.test(slots[i])) endT += s0.tss; if (/^LONG/.test(slots[i])) longT += s0.tss;
  }
  const delta = remain - planned;
  let fEnd = endT > 0 ? Math.min(crunchOn ? 1 : 1.3, Math.max(0.6, 1 + delta / endT)) : 1;     // time-crunched: no longer endurance
  const delta2 = delta - endT * (fEnd - 1);
  let fLong = longT > 0 ? Math.min(1.0, Math.max(0.75, 1 + delta2 / longT)) : 1;
  if (delta2 > 40 && firstPlan > 0)
    notes.push(`The week target is out of reach without cramming in the missed sessions. That's fine: consistency beats catching up.`);
  if (remain <= 0) {
    for (let i = firstPlan; i < 7; i++) if (!locked[i] && !offTxt[i]) slots[i] = (i % 2) ? recFor(slots[i]) : 'REST';
    notes.push('The weekly load target is already reached: only easy days from here.');
  }
  // Hours this week (B59, feedback hours_week): the week is fitted to the time, cutting the least important first:
  // endurance volume to its minimum, then endurance days, recovery spins, short key sessions, the long ride
  // (to 2 h at most), and finally a key session. Races stay.
  const hoursCap = FB.hoursWeek(mon);
  let hoursCut = null;
  if (hoursCap != null) {
    const budget = Math.max(0, hoursCap * 60 - doneTrain.reduce((x, a) => x + (a.mt || 0) / 60, 0));
    const durOf = i => slots[i] === 'RACE' ? raceS[i].dur : _fit(c, _sess(c, slots[i], fEnd, fLong, isShort(i), vOf(i, slots[i])), cap[i], fEnd, fLong).dur || 0;
    const est = () => [...Array(7).keys()].filter(i => i >= firstPlan).reduce((x, i) => x + durOf(i), 0);
    const cut = [];
    const free = i => i >= firstPlan && !locked[i] && slots[i] !== 'RACE';
    const steps = [
      () => { if (fEnd > 0.6 || fLong > 0.75) { fEnd = Math.min(fEnd, 0.6); fLong = Math.min(fLong, 0.75); return 'E'; } },
      () => { const i = [...Array(7).keys()].filter(x => free(x) && /^END/.test(slots[x])).sort((a, b) => durOf(b) - durOf(a))[0];
              if (i !== undefined) { slots[i] = 'REST'; return `D${i}`; } },
      () => { const i = [...Array(7).keys()].reverse().find(x => free(x) && (isRec(slots[x]) || slots[x] === 'OPEN'));
              if (i !== undefined) { slots[i] = 'REST'; return `D${i}`; } },
      () => { const i = [...Array(7).keys()].find(x => free(x) && _KEYC.includes(slots[x]) && !isShort(x));
              if (i !== undefined) { shortDays.add(i); return 'K'; } },
      () => { const i = [...Array(7).keys()].find(x => free(x) && /^LONG/.test(slots[x]));
              if (i !== undefined) { slots[i] = 'END120'; return 'L'; } },
      () => { const i = [...Array(7).keys()].reverse().find(x => free(x) && _KEYC.includes(slots[x]));
              if (i !== undefined) { const n = _lc(_sess(c, slots[i]).name); slots[i] = 'REST'; return `no ${n}`; } },
    ];
    for (let pass = 0, more = true; more && pass < 3; pass++) {   // a long ride cut to 2 h can still go in the next pass
      more = false;
      for (const st of steps) {
        while (est() > budget) { const r = st(); if (!r) break; cut.push(r); more = true; }
        if (est() <= budget) { more = false; break; }
      }
    }
    if (cut.length) {
      const hTxt = _durTxt(hoursCap * 60);
      // one plain list: "shorter endurance rides, no ride on Wednesday and Friday, short key sessions"
      const offD = [...Array(7).keys()].filter(i => cut.includes(`D${i}`) && slots[i] === 'REST').map(i => _fmtDay(days[i], 'wd'));
      const parts = [cut.includes('E') ? 'shorter endurance rides' : null,
                     offD.length ? `no ride on ${offD.length > 1 ? offD.slice(0, -1).join(', ') + ' and ' + offD[offD.length - 1] : offD[0]}` : null,
                     cut.includes('K') ? 'short key sessions' : null, cut.includes('L') ? 'a shorter long ride' : null,
                     cut.filter(x => /^no /.test(x)).length ? `${cut.filter(x => /^no /.test(x)).length === 1 ? 'one key session' : 'both key sessions'} dropped` : null];
      hoursCut = { hours: hoursCap, cut: parts.filter(Boolean) };
      notes.push(`Fitted to your ${hTxt} this week: ${hoursCut.cut.join(', ')}.` + (est() > budget ? ' Races and the days around them stay as they are.' : ''));
      changes.push(`Week fitted to your ${hTxt}.`);
    }
  }
  // Fit to the target (B59): the week template has minimum durations (endurance 45 min, long ride 75% of its length,
  // a fixed recovery week), so at low fitness an easy week planned more than its target, and at high fitness a build
  // week less. Planned load is brought to within ±10% of the target: lighter first by shorter endurance rides, then
  // endurance days become recovery spins, openers spins, spins rest days, key sessions short versions, the long ride
  // 2 h; heavier, in projected weeks only (no hours limit, nobody ill; the Coach tab never crams in missed load mid-week) by longer endurance rides (to 2 h) and a long ride
  // up to 25% longer. Race days and the days around them stay.
  const fitTo = { down: [], up: false };
  if (remain > 0) {
    const tssOf = i => slots[i] === 'RACE' ? raceS[i].tss : (_fit(c, _sess(c, slots[i], fEnd, fLong, isShort(i), vOf(i, slots[i])), cap[i], fEnd, fLong).tss || 0);
    const est = () => [...Array(7).keys()].filter(i => i >= firstPlan).reduce((x, i) => x + tssOf(i), 0);
    const free = i => i >= firstPlan && !locked[i] && slots[i] !== 'RACE' && !offTxt[i];
    const pick = (re, asc = true) => [...Array(7).keys()].filter(x => free(x) && re.test(slots[x] || ''))
      .sort((a, b) => (asc ? 1 : -1) * (tssOf(a) - tssOf(b)) || b - a)[0];
    // each step returns [tag, undo, redo]: the last step is taken back when that lands closer to the target
    const setSlot = (i, v, tag) => { const o = slots[i]; slots[i] = v; return [tag, () => { slots[i] = o; }, () => { slots[i] = v; }]; };
    const steps = [
      () => { if (fEnd > 0.6 || fLong > 0.75) {
                const o = [fEnd, fLong];
                if (fEnd > 0.6) fEnd = Math.max(0.6, +(fEnd - 0.05).toFixed(2)); else fLong = Math.max(0.75, +(fLong - 0.05).toFixed(2));
                const n = [fEnd, fLong];
                return ['E', () => { [fEnd, fLong] = o; }, () => { [fEnd, fLong] = n; }]; } },
      () => { const i = pick(/^END/); if (i !== undefined) return setSlot(i, recFor(slots[i]), 'R'); },
      () => { const i = pick(/^OPEN$/); if (i !== undefined) return setSlot(i, 'REC', 'O'); },
      () => { const i = pick(/^RECR?$/); if (i !== undefined) return setSlot(i, 'REST', 'X'); },
      () => { const i = [...Array(7).keys()].find(x => free(x) && _KEYC.includes(slots[x]) && !isShort(x));
              if (i !== undefined) { shortDays.add(i); return ['K', () => shortDays.delete(i), () => shortDays.add(i)]; } },
      () => { const i = pick(/^LONG/); if (i !== undefined && _sess(c, slots[i], 1, fLong).dur > 120) return setSlot(i, 'END120', 'L'); },
      () => { const ks = [...Array(7).keys()].filter(x => free(x) && _KEYC.includes(slots[x]));      // keep one key session
              if (ks.length >= 2) return setSlot(ks[ks.length - 1], recFor(slots[ks[ks.length - 1]]), 'D'); },
    ];
    let last = null;
    const HI = 1.05 * remain;                                 // aim just above the target: a heavier week lifts next week's ACWR
    for (let pass = 0, more = true; more && pass < 3 && est() > HI; pass++) {
      more = false;
      for (const st of steps) {
        while (est() > HI) { const r = st(); if (!r) break; fitTo.down.push(r[0]); last = r; more = true; }
        if (est() <= HI) break;
      }
    }
    if (last && est() < 0.9 * remain) {
      const e1 = Math.abs(est() - remain); last[1]();
      if (Math.abs(est() - remain) > e1 || est() > 1.1 * remain) last[2](); else fitTo.down.pop();
    }
    if (c._proj && hoursCap == null && !ill.some(Boolean) && type !== 'taper') {
      while (est() < 0.9 * remain && fEnd < (crunchOn ? 1 : 1.5)) { fEnd = +(fEnd + 0.05).toFixed(2); fitTo.up = true; }
      while (est() < 0.9 * remain && fLong < 1.25) { fLong = +(fLong + 0.05).toFixed(2); fitTo.up = true; }
    }
    // a projected week with days fixed by a race (taper, opener, race, the easy days after) or days you blocked or
    // skipped can't take more without cramming: its target is what the week holds
    if (c._proj && (locked.some(Boolean) || Object.keys(offTxt).length) && est() < 0.9 * remain) {
      const cut = remain - est(); target -= cut; trainTarget = Math.max(0, trainTarget - cut); fitTo.raceHeld = true;
    }
  }
  const ranRecently = acts.some(a => /Run/.test(a.sport_type) && a.kind === 'training') || !!c._runFocus;

  // Today's readiness and how you say you feel adjust today's session (and make tomorrow's key
  // session conditional). Your feeling counts as much as the data; disagreements are spelled out.
  const R = _readiness(c, today);
  const KEYS = _KEYC;
  const fT = FB.feel[today] || null;
  // Low confidence softens the reaction (B10): a red reading acts as amber, an amber one only informs.
  const Rlvl = !R.hasData ? null : R.confidence === 'low' ? { r: 'a', a: 'g', g: 'g' }[R.level] : R.level;
  const softened = R.hasData && Rlvl !== R.level;
  let lvl = Rlvl, src = 'data';
  const tagTxt = fT ? (fT.tags || []).filter(t => TAGS[t]).map(t => TAGS[t]) : [];
  const feelTxt = fT ? (tagTxt.length ? tagTxt.join(' and ') : `feel ${FEEL[fT.value] || 'off'}`) : '';
  if (fT && !ill[todayIdx]) {
    const v = +fT.value;
    if (v <= 2 || tagTxt.length) { src = R.hasData && Rlvl !== 'g' ? 'both' : 'feel'; lvl = lvl === 'a' || lvl === 'r' ? 'r' : 'a'; }
    else if (v >= 4 && lvl === 'r') { src = 'conflict'; lvl = 'a'; }
    else if (v >= 4 && lvl === 'a') src = 'conflict';
  }
  const who = src === 'feel'
      ? `You said you ${feelTxt}` + (R.hasData && Rlvl === 'g' && !softened ? ' (HRV and sleep look normal, so likely fatigue or stress rather than illness)' : '')
    : src === 'both' ? `You ${feelTxt} and your recovery markers are down`
    : src === 'conflict' ? `You feel ${FEEL[fT.value]}, but your recovery markers are ${Rlvl === 'r' ? 'low' : 'reduced'}`
    : softened ? `Readiness looks ${R.level === 'r' ? 'low' : 'reduced'}, but the evidence is weak (${R.confidenceNote})`
    : lvl === 'r' ? 'Readiness is low' : 'Readiness is reduced';
  let reducedToday = false;
  let rx = null, condIdx = null;                            // short copy (UX 2): how today's readiness reaction went
  if (lvl && lvl !== 'g' && !ill[todayIdx] && todayIdx >= firstPlan && slots[todayIdx] === 'RACE') {
    add(todayIdx, `${who}: start conservatively and decide after the first 20–30 minutes; if you feel unwell, ride easy or stop.`);
    rx = { kind: 'race' };
  }
  else if (lvl && lvl !== 'g' && !ill[todayIdx] && cap[todayIdx] !== 0 && todayIdx >= firstPlan && slots[todayIdx]) {
    const cur = slots[todayIdx], isKey = KEYS.includes(cur), name = _lc(_sess(c, cur, fEnd, fLong).name);
    if (src !== 'data') changes.push(`Today: ${who.charAt(0).toLowerCase()}${who.slice(1)}.`);
    if (lvl === 'r') {
      if (isKey) {
        slots[todayIdx] = recFor(cur);
        const order = [...Array(7).keys()].filter(i => i > todayIdx + 1).concat(todayIdx + 1 < 7 ? [todayIdx + 1] : []);
        const pk = placeKey(cur, order), j = pk ? pk.j : undefined;
        if (j !== undefined) {
          slots[j] = cur;
          add(j, (src === 'data' ? 'Moved here from today because your readiness was low.' : 'Moved here from today because you felt off.') +
                 (j === todayIdx + 1 ? ` Only if you feel fine that morning and HRV is back in range; otherwise ride easy${pk.long !== undefined ? ` and keep ${_fmtDay(days[pk.long])}'s long ride` : ''}, and pick up the ${name} next week.` : ''));
          add(todayIdx, `${who}, so we move the ${name} to ${_fmtDay(days[j])}. Easy spin or rest today.`);
          rx = { kind: 'moved', key: cur, to: j, name };
          changes.push(`${_sess(c, cur).name} moved from today to ${_fmtDay(days[j])}.`);
        } else {
          const L = longIdx();
          rx = { kind: 'nomove', key: cur, name };
          add(todayIdx, `${who}: no good day left for the ${name} on its own. Easy spin or rest today.` +
              (L !== undefined ? ` If you feel good by ${_fmtDay(days[L])}, put a short version into the long ride (3 × 4 min hard after the warm-up).` : ''));
        }
      } else if (cur !== 'REST' && !isRec(cur)) {
        slots[todayIdx] = recFor(cur);
        add(todayIdx, `${who}: ${slots[todayIdx] === 'RECR' ? 'easy jog' : 'easy spin'} or rest instead of the planned ${name}.`);
        rx = { kind: 'rec', cur, name };
      } else {
        add(todayIdx, `${who}: good that today is easy. Prioritise sleep.`);
        rx = { kind: 'easyok' };
      }
    } else {
      if (isKey) reducedToday = true;
      // the zone in the wording follows the session: a recovery spin is Z1, endurance and long rides are Z2 (UX 2 copy fix)
      const keep = isRec(cur) ? 'keep it very easy (Z1)' : /^(END|LONG)/.test(cur) ? 'keep it strictly in Z2' : 'keep it easy';
      if (cur !== 'REST') add(todayIdx, isKey
        ? `${who}: do the session, but cut the main set by a third and stop if ${c._hr ? 'the effort feels much harder than usual' : 'power fades'} or heart rate runs unusually high.`
        : `${who}: ${keep} and cut it short if your legs feel heavy.`);
      if (cur !== 'REST') rx = { kind: isKey ? 'keyreduced' : 'easyreduced', key: cur, name };
    }
  }
  if (softened && lvl === 'g' && !ill[todayIdx] && todayIdx >= firstPlan && slots[todayIdx] && slots[todayIdx] !== 'REST' && !isRec(slots[todayIdx])) {
    rx = { kind: 'softened' };
    add(todayIdx, `Readiness looks reduced, but the evidence is weak (${R.confidenceNote}), so the plan stays as it is. Go by feel and ease off if the session feels harder than usual.`);
  }
  if (lvl && lvl !== 'g') {
    const t = todayIdx + 1;
    if (t >= firstPlan && t < 7 && KEYS.includes(slots[t]) && !adj[t]) {
      adj[t] = 'Only if you feel fine and your HRV is back in its normal range that morning. The plan re-checks when you open the app.'; condIdx = t;
    }
  }

  // Weather (B16): move an unfit outdoor ride to a dry day nearby when hard and easy days stay apart.
  // a second session of one family this week takes the next format of the rotation
  // B91: the same for run families (both mode: run codes; running mode: the bike codes become runs)
  const rfOf = x => !x ? null : _isRunCode(x) ? x.replace(/\d+$/, '') === 'RVO' ? 'RVO2' : x : c._sport === 'running' ? RUN_OF[x] || null : null;
  const cOf = i => {
    let o = FMT_FAMS.includes(slots[i]) && slots.slice(firstPlan, i).includes(slots[i])
      ? { ...c, _fmt: { ...c._fmt, [slots[i]]: c._fmt2[slots[i]] }, _fmtK: { ...c._fmtK, [slots[i]]: c._fmtK2[slots[i]] }, _fmtWhy: { ...c._fmtWhy, [slots[i]]: 'rot' } } : c;
    const rf = rfOf(slots[i]);
    if (RUN_FMT_FAMS.includes(rf) && slots.slice(firstPlan, i).some(x => rfOf(x) === rf))
      o = { ...o, _rfmt: { ...c._rfmt, [rf]: c._rfmt2[rf] }, _rfmtK: { ...c._rfmtK, [rf]: c._rfmtK2[rf] }, _rfmtWhy: { ...c._rfmtWhy, [rf]: 'rot' } };
    return o;
  };
  const finOf = i => !slots[i] ? null : slots[i] === 'RACE' ? raceS[i]
    : locked[i] ? _fit(cOf(i), _sess(cOf(i), slots[i], 1, 1, isShort(i), vOf(i, slots[i])), cap[i], 1, 1)
    : _fit(cOf(i), _sess(cOf(i), slots[i], fEnd, fLong, isShort(i), vOf(i, slots[i])), cap[i], fEnd, fLong);
  const wxOn = !!c.weather && c.weather.v === 1 && c.weather.local_date >= _addDays(today, -1);
  const wxNoted = new Set(), wxNoSwap = new Set(), wxMoved = {};
  const wxOutdoor = (i, s) => !!s && !locked[i] && !ill[i] && slots[i] !== 'RACE' && (s.base === 'END' || s.base === 'LONG') && s.venue !== 'indoor' && s.dur >= WX.minRide;
  if (wxOn) {
    const kind = (sl, x) => x < 0 || x > 6 ? 'E' : x < firstPlan ? (hardIdx.has(x) ? 'H' : bigIdx.has(x) ? 'L' : 'E')
      : sl[x] === 'RACE' ? 'H' : _KEYC.includes(sl[x]) ? 'H' : /^LONG/.test(sl[x] || '') ? 'L' : 'E';
    const viol = (sl, x) => { const a = kind(sl, x), b = kind(sl, x + 1); return x >= 0 && x < 6 && ((b === 'H' && a !== 'E') || (a === 'L' && b === 'L')); };
    const spacingOk = (i, j) => {
      const sl = slots.slice(); [sl[i], sl[j]] = [sl[j], sl[i]];
      // as for moving a long ride elsewhere: the day it lands on has no hard day next to it
      return ![i - 1, i, j - 1, j].some(x => viol(sl, x)) && kind(sl, j - 1) !== 'H' && kind(sl, j + 1) !== 'H';
    };
    const nearEvent = x => [x - 1, x, x + 1].some(y => y >= 0 && y < 7 && (locked[y] || (ER.dayEv[y] || []).length));
    const fixed = new Set();
    const order = [...Array(7).keys()].filter(i => i >= firstPlan);
    const rank = i => /^LONG/.test(slots[i] || '') ? 0 : 1;
    order.sort((a, b) => rank(a) - rank(b) || a - b);
    for (const i of order) {
      const s = finOf(i);
      if (fixed.has(i) || !wxOutdoor(i, s) || !(s.base === 'LONG' || s.dur >= 90)) continue;
      const w = _wxWindow(c, days[i], s.dur);
      if (!w || !w.reasons.length) continue;
      const cands = [...Array(7).keys()].filter(j => j >= firstPlan && j !== i && Math.abs(j - i) <= WX.swapDays && !fixed.has(j) && !locked[j] && !ill[j] &&
                                                   /^(END|REC)/.test(slots[j] || '') && !(ER.dayEv[j] || []).length &&
                                                   (cap[j] == null || cap[j] >= s.dur) && (s.base !== 'LONG' || !nearEvent(j)))
        .sort((a, b) => Math.abs(a - i) - Math.abs(b - i) || b - a);
      const j = cands.find(x => { const wj = _wxWindow(c, days[x], s.dur); return wj && !wj.reasons.length && spacingOk(i, x); });
      if (j === undefined) { wxNoSwap.add(i); continue; }
      const wj = _wxWindow(c, days[j], s.dur), other = finOf(j), alt = _wxIndoor(s);
      const name = _lc(s.name), why = _wxReasonText(w, s.dur);
      [slots[i], slots[j]] = [slots[j], slots[i]];
      const ai = adj[i], aj = adj[j];
      if (aj === undefined) delete adj[i]; else adj[i] = aj;
      if (ai === undefined) delete adj[j]; else adj[j] = ai;
      fixed.add(i); fixed.add(j); wxNoted.add(i); wxNoted.add(j);
      wxMoved[j] = `from ${_fmtDay(days[i], 'wd')}`;
      add(i, `${_DAYL(days[i])}: ${why} forecast. The ${name} moves to ${_DAYL(days[j])} (${wj.rain >= 0.1 ? `${_wxN(wj.rain)} mm of rain` : 'dry'}), and ${_DAYL(days[j])}'s ${_lc(other.name)} comes here. ` +
             `If you prefer to keep the ${name} today: ${alt.text}.`);
      add(j, `${name.charAt(0).toUpperCase()}${name.slice(1)} moved here from ${_DAYL(days[i])}: ${why} forecast there, a dry window here (${_wxHH(wj.s)}–${_wxHH(wj.e)}).`);
      changes.push(`${s.name} moved to ${_fmtDay(days[j])}: ${why} forecast on ${_fmtDay(days[i])}.`);
    }
  }
  // Race-specific long ride (gravel, gran fondo): durability late in the ride and race fuelling.
  if (emph && emph.long && (type === 'peak' || (wp.key === 'build' && type !== 'recovery'))) {
    const Li = longIdx();
    if (Li !== undefined && Li >= todayIdx) {
      const sst = c._hr ? `${Math.round(_lthr(c) * 0.90)}–${Math.round(_lthr(c) * 0.95)} bpm` : `${Math.round(c.ftp * 0.88)}–${Math.round(c.ftp * 0.94)} W`;
      add(Li, `${type === 'peak' ? 'Race simulation' : 'Race focus'} for ${wp.ev.name}: in the last hour, 2 × 15 min at sweet spot (${sst}) to train durability on tired legs; eat and drink as planned for race day (${wp.ev.hours >= 3 ? '80–90' : '60–80'} g carbs per hour).`);
    }
  }
  for (const i of Object.keys(rnote)) adj[i] = adj[i] ? `${rnote[i]} ${adj[i]}` : rnote[i];
  // Final sessions, cut to the time available
  const fin = days.map((d, i) => finOf(i));
  // B85: run days, run volume (at most +10 % a week) and the long run (at most 30 %) in running and both mode; bricks
  if (SP !== 'cycling' && c._load) {
    const ra = doneTrain.filter(_isRun), rc = c._load.run.ctl;
    const maxDays = SP === 'running' ? (rc < 15 ? 3 : rc < 30 ? 4 : rc < 45 ? 5 : 6) : (rc < 20 ? 2 : rc < 40 ? 3 : 4);
    const ahead = c._proj && c._loadMon ? Math.max(0, Math.round(_span(c._loadMon, mon) / 7)) : 0;
    const capMin = Math.max(90, Math.round(c._load.run.avgWeekMin * Math.pow(1.10, 1 + ahead)));
    notes.push(..._runWeekGuard(c, fin, firstPlan, { min: ra.reduce((x, a) => x + (a.mt || 0) / 60, 0), days: new Set(ra.map(a => a.date)).size }, maxDays, capMin));
    if (SP === 'both' && wp && MULTI_EV.includes(wp.ev.sport) && ['build', 'peak'].includes(wp.key) && ['build', 'peak'].includes(type)) {
      const bi = fin.findIndex((s, i) => i >= firstPlan && s && s.base === 'LONG');
      if (bi >= 0) { fin[bi] = _brick(c, fin[bi], wp.ev); why.push(`Brick for ${wp.ev.name}: the long ride ends with a ${fin[bi].brick.run} min easy run.`); }
    }
  }
  fin.forEach((s, i) => { if (s && i >= firstPlan) fin[i] = { ...s, workouts: _matches(c, s, cap[i]) }; });
  // Weather (B16): the forecast for each remaining day, the indoor version and a note where the ride is unfit
  const WXI = [];
  if (wxOn) fin.forEach((s, i) => {
    if (i < firstPlan || !s) return;
    const w = _wxDay(c, days[i], s);
    if (!w) return;
    WXI[i] = w;
    if (wxOutdoor(i, s) && w.reasons.length) {
      const alt = _wxIndoor(s);
      w.alert = w.reasons; w.alt = alt;
      if (!wxNoted.has(i)) {
        const wr = _wxWindow(c, days[i], s.dur);
        add(i, `${_DAYL(days[i])}: ${_wxReasonText(wr, s.dur)} forecast for the ${_lc(s.name)}. ` +
               `Ride it indoors instead: ${alt.text}${alt.tss < 0.85 * s.tss ? `, about ${Math.round(alt.tss / s.tss * 100)} % of the outdoor load` : ''}, or pick a dry window if one opens up.` +
               (wxNoSwap.has(i) ? ' No dry day nearby fits without stacking hard days.' : ''));
        changes.push(`${_fmtDay(days[i])}: ${_lc(s.name)} suggested indoors (${_wxReasonText(wr, s.dur)}).`);
      }
    }
    if (wxMoved[i]) w.moved = wxMoved[i];
  });
  fin.forEach((s, i) => { const f = s && _sessFuel(c, s, WXI[i]); if (f) fin[i] = { ...fin[i], fuel: f }; });   // fuelling (B15), heat from the forecast (B16)
  let testPlaced = false;
  fin.forEach((s, i) => {
    if (!s) return;
    if (s.test && i >= firstPlan && !testPlaced) { testPlaced = true; why.push(testWhy); add(i, 'Test day: do it fresh, after an easy day. If it goes well, your power zones update with the new FTP.'); }
    if (s.capNote) { add(i, s.capNote); changes.push(`${_fmtDay(days[i])}: ${s.capNote.charAt(0).toLowerCase()}${s.capNote.slice(1)}`); }
    if (i === todayIdx && reducedToday && s.key) fin[i] = { ...s, reduced: true };
    const r = s.key && rated[s.base];
    const cf = s.key && !s.test ? CR.fam[s.base === 'SST' ? 'THR' : s.base] : null;
    const held = !!(cf && cf.f != null);                    // the session fell short: no raise, whatever the rating says
    if (r && r.a.date < days[i]) {
      const t = `your last ${_classify(r.a, c).type.toLowerCase()} session on ${_fmtDay(r.a.date)} ${RPE[r.v]}`;
      if (c._hr && r.v === 5) add(i, `Ease off a little and stay in the lower half of the range: ${t}.`);
      else if (c._hr && r.v <= 2) { if (!held) add(i, `Aim for the upper half of the range this time: ${t}.`); }
      else if (r.v === 5) add(i, `Targets 3% lower: ${t}.`);
      else if (r.v <= 2) { if (!held) add(i, `Targets ${r.v === 1 ? 3 : 2}% higher: ${t}.`); }
      else if (r.v === 4) add(i, `Same targets as last time (${t}); focus on finishing every rep.`);
    }
    if (cf && i >= firstPlan && !(cf.f == null && r)) add(i, cf.note);
    if (CR.easy && !easyNoted && i >= firstPlan && ['END', 'LONG', 'REC'].includes(s.base)) { easyNoted = true; add(i, CR.easy); }
  });

  if (FI && FI.source === 'auto' && FI.confidence === 'low' && testSkip && testSkip !== 'heart-rate mode')
    notes.push(`Your FTP of ${FI.ftp} W is uncertain, but no test this week (${testSkip}). Test once things are calmer.`);
  if (c._ftpTest && !testPlaced)
    notes.push(`Your FTP of ${FI.ftp} W is uncertain: a 20-minute test would help, but it didn't fit this week.`);
  if (FI && FI.breakthrough) notes.push(FI.breakthrough);

  // Core & stability: target sessions per week, at least 48 h apart, on easy days first.
  const coreDone = new Set(wk.filter(a => a.kind === 'strength').map(a => days.indexOf(a.date)).filter(i => i >= 0));
  let needCore = Math.max(0, FB.coreTarget - coreDone.size);
  // What the extra session is (B18): core circuit, strength or mobility, by phase. Race season (peak, taper,
  // race week, after a race) and recovery weeks: mobility only. Build: one maintenance strength session a week,
  // the rest core. Base or no race: the first session is progressive strength, the rest core.
  const phKey = wp ? wp.key : PH ? PH.key : 'base';
  const mobWeek = type === 'recovery' || type === 'taper' || type === 'peak' || ['peak', 'taper', 'raceweek', 'race', 'recovery'].includes(phKey);
  const restKind = mobWeek ? 'MOB' : 'CORE';
  const firstKind = mobWeek ? 'MOB' : phKey === 'build' ? 'MAINT' : 'STR';
  const kindMin = k => _strSess(k, 0).minutes;
  const coreDays = new Map();                                    // day index -> 'CORE' | 'STR' | 'MAINT' | 'MOB'
  const near = i => [...coreDone, ...coreDays.keys()].some(x => Math.abs(x - i) < 2);
  const rank = i => { const b = fin[i] ? fin[i].base : 'REST'; return b === 'REST' ? 0 : b === 'REC' || b === 'RECR' ? 1 : (b === 'END' || b === 'OPEN') ? 2 : b === 'LONG' ? 4 : 3; };
  const coreFrom = coreDone.has(todayIdx) ? todayIdx + 1 : todayIdx;
  // no core on race day, the two days before it or the first day after it
  const noCore = i => { const r = role(i), n1 = role(i + 1), n2 = role(i + 2);
    return !!r && (r.role === 'race' || r.role === 'opener' || (r.post && r.k === 1)) ||
           !!(n1 && n1.role === 'race' && n1.ev.prio !== 'C') || !!(n2 && n2.role === 'race' && n2.ev.prio === 'A'); };
  // heavy work never goes the day before a key session (the strength session is the one with load)
  const beforeKey = i => !!(fin[i + 1] && fin[i + 1].key);
  const fitsKind = (i, k) => cap[i] == null || cap[i] - ((fin[i] && fin[i].dur) || 0) >= kindMin(k);
  const cand = [...Array(7).keys()]
    .filter(i => i >= coreFrom && !isIll(i) && !(i === todayIdx && lvl && lvl !== 'g'))   // no extras on a reduced day
    .filter(i => !noCore(i))
    .sort((a, b) => rank(a) - rank(b) || a - b);
  // progression step (B18): strength weeks in a row, minus a step after a hard strength session
  const prog = _strStep(past, acts, today, FB);
  // B93: with a strength profile the sessions come from the pattern model (_spSession) for the equipment of the day
  const SPF = FB.strength;
  const spWeek = Math.round(_span(FMT_EPOCH, days[0]) / 7);
  const gymOn = !!(SPF && SPF.gym && SPF.where !== 'home');
  const gymDay = i => gymOn && (SPF.gymDays.length === 0 || SPF.gymDays.includes(i + 1));
  const heavyK = k => k === 'STR' || k === 'MAINT' || k === 'DELOAD';
  const spBuild = (i, kd, k) => _spSession(kd, { ctx: _spCtx(SPF, gymDay(i) && (heavyK(kd) || SPF.where === 'gym')),
    step: heavyK(kd) && k === 0 ? prog.step : prog.base, weeks: prog.weeks, v: spWeek, k: k || 0 });
  const spBuilt = new Map();
  if (SPF) {
    // what the week gets: race season and illness mobility only; recovery week one deload; build one maintenance session;
    // base up to two strength sessions (one when the focus is only core or mobility); the rest core (the last mobility with that focus)
    const N = FB.coreTarget, ill7 = ill.some(x => x) || !!FB.open;
    const raceSeason = ['peak', 'taper', 'raceweek', 'race', 'recovery'].includes(phKey) || type === 'peak' || type === 'taper';
    const restOf = n => { const r = Array(Math.max(0, n)).fill('CORE'); if (SPF.focus.includes('mobility') && r.length >= 2) r[r.length - 1] = 'MOB'; return r; };
    let kinds;
    if (raceSeason || (type === 'recovery' && ill7)) kinds = Array(N).fill('MOB');
    else if (type === 'recovery') kinds = N ? ['DELOAD', ...Array(N - 1).fill('MOB')] : [];
    else if (phKey === 'build') kinds = N ? ['MAINT', ...restOf(N - 1)] : [];
    else {
      const nStr = Math.min(N, SPF.focus.length && !SPF.focus.some(f => f === 'strength' || f === 'bone' || f === 'resilience') ? 1 : 2);
      kinds = [...Array(nStr).fill('STR'), ...restOf(N - nStr)];
    }
    kinds = kinds.slice(Math.min(kinds.length, coreDone.size));          // sessions already done this week count from the front
    // placement: heavy sessions never the day before a key session (nor the day after a strength session last Sunday), ideally
    // on the key day itself (hard days hard), then rest and easy days; at least 48 h between any two (near); gym only on gym days
    const strYest = acts.some(a => a.kind === 'strength' && a.date === _addDays(days[0], -1));
    const EASY = ['REC', 'RECR', 'END', 'ENDR', 'OPEN'];
    let homeNote = false;
    for (const kd of kinds) {
      if (needCore <= 0) break;
      const heavy = heavyK(kd);
      const ok = (i, strict) => !near(i) && !coreDays.has(i) && (!heavy || (!beforeKey(i) && !(i === 0 && strYest))) &&
        (!heavy || !strict || SPF.where !== 'gym' || !gymOn || gymDay(i));
      const sc = i => {
        const b = fin[i] ? fin[i].base : 'REST', key = !!(fin[i] && fin[i].key);
        let x = heavy ? (key ? 0 : b === 'REST' ? 1 : EASY.includes(b) ? 1.5 : /^LONG/.test(b) ? 4 : 3) : rank(i);
        if (SPF.days.includes(i + 1)) x -= 2;
        if (heavy && gymDay(i)) x -= 0.5;
        return x + i * 0.01;
      };
      let best = null;
      for (const strict of [true, false]) {
        for (const i of cand) {
          if (!ok(i, strict)) continue;
          const sx = spBuild(i, kd, 0);
          if (cap[i] != null && cap[i] - ((fin[i] && fin[i].dur) || 0) < sx.minutes) continue;
          const v = sc(i);
          if (!best || v < best.v) best = { i, v };
        }
        if (best) { if (!strict) homeNote = true; break; }
      }
      if (best) { coreDays.set(best.i, kd); needCore--; }
    }
    const seen = {};
    for (const i of [...coreDays.keys()].sort((a, b) => a - b)) { const kd = coreDays.get(i), g = heavyK(kd) ? 'H' : kd; seen[g] = (seen[g] || 0) + 1; spBuilt.set(i, spBuild(i, kd, seen[g] - 1)); }
    if (homeNote && [...spBuilt.values()].some(x => x.place === 'home' && x.code === 'STR')) notes.push('No gym day fits the strength session this week: a home version instead.');
  } else {
    let strDone = firstKind === restKind;
    for (const i of cand) {
      if (needCore <= 0 || near(i)) continue;
      const k = !strDone && !beforeKey(i) && fitsKind(i, firstKind) ? firstKind : restKind;
      if (!fitsKind(i, k)) continue;
      if (k === firstKind) strDone = true;
      coreDays.set(i, k); needCore--;
    }
  }
  if (needCore > 0 && FB.coreTarget > 0 && !ill.slice(todayIdx).some(x => x === 'neck' || x === 'body') && evOn &&
      [...Array(7).keys()].some(i => i >= coreFrom && noCore(i)))
    notes.push(`${needCore === 1 ? 'One core session' : `${needCore} core sessions`} fewer this week: no core around the race. Back to ${FB.coreTarget} next week.`);
  else if (needCore > 0 && FB.coreTarget > 0 && !ill.slice(todayIdx).some(x => x === 'neck' || x === 'body'))
    notes.push(`${needCore === 1 ? 'One core session doesn\'t' : `${needCore} core sessions don't`} fit this week with 48 h between them. That's fine; aim for ${FB.coreTarget} next week.`);

  // the week's strength session takes the rating nudge (the next strength session); the core sessions use the base step
  if (prog.why && [...coreDays.values()].some(k => k === 'STR' || k === 'MAINT' || k === 'DELOAD')) notes.push(prog.why);
  const strIdx = [...coreDays.keys()].filter(i => coreDays.get(i) === 'STR' || coreDays.get(i) === 'MAINT').sort((a, b) => a - b)[0];
  const plan = days.map((d, i) => {
    const done = wk.filter(a => a.date === d);
    const status = i < firstPlan ? (d === today ? 'today-done' : 'past') : (d === today ? 'today' : 'future');
    const kind = coreDays.get(i);
    let extra = null, row = null;
    if (kind && SPF) {                                         // B93: the profile model
      extra = { ...spBuilt.get(i) };
      const after = fin[i] && fin[i].key ? (c._sport === 'running' ? 'After the run. ' : 'After the ride. ') : '';
      const where = extra.place === 'gym' ? 'At the gym. ' : 'At home. ';
      const note = extra.block === 'mob' ? (type === 'recovery' ? 'Deload week: mobility only. ' : 'Mobility only this week. ')
                 : extra.block === 'core' ? `${extra.rounds} rounds of the circuit. Slow and controlled; stop a set before your form breaks.` : SP_DESC[extra.block];
      extra.desc = (where + after + note).trim();
    } else if (kind) {
      const step = i === strIdx ? prog.step : prog.base;
      extra = _strSess(kind, step, { deload: type === 'recovery' });
      const after = fin[i] && fin[i].key ? 'After the ride. ' : '';
      const note = kind === 'MOB' ? (type === 'recovery' ? 'Deload week: mobility only. ' : 'Mobility only this week. ')
                 : kind === 'CORE' ? `${extra.rounds} rounds of the circuit. `
                 : kind === 'MAINT' ? 'Maintenance: two sets, no progression. ' : `Progressive: step ${step + 1} of ${STR_MAX_STEP + 1}. `;
      extra.desc = after + note + (kind === 'CORE' ? 'Slow and controlled; stop a set before your form breaks.'
                 : kind === 'STR' ? 'Heavier with each step: add load when the last reps are still clean.' : '');
      extra.desc = extra.desc.trim();
    }
    // B93: indoor rowing as the alternative to an easy ride or run (and to a base-phase key session) when a rower is there that day
    if (SPF && i >= firstPlan && fin[i] && (SPF.equip.includes('rower') || gymDay(i))) {
      const s0 = fin[i];
      if (['END', 'ENDR', 'REC', 'RECR'].includes(s0.base) && s0.dur >= 20) row = _spRow('z2', s0.dur);
      else if (s0.key && !s0.race && !s0.test && phKey === 'base' && !isIll(i)) row = _spRow('int', s0.dur);
    }
    return { date: d, i, status, done, sess: fin[i], adj: adj[i] || null, extra, row, coreDone: coreDone.has(i), cap: cap[i], ill: ill[i],
             evs: ER.dayEv[i] || null, role: role(i) ? role(i).role : null, weather: WXI[i] || null };
  });
  for (const i of Object.keys(raceS)) if (raceS[i].tss && fin[i] && fin[i].race && ill[i] !== 'body') {
    const e = ER.R[i].ev;
    if (!(ER.R[i].m && ER.R[i].m.mode === 'easy')) notes.push(`Fuelling for ${e.name}: ${_fuel(e)}`);
  }
  const plannedTss = plan.reduce((x, p) => x + (p.sess ? p.sess.tss : 0), 0);
  if ((hoursCut || crunchOn) && doneTrainTss + plannedTss + commuteWk < target) {     // the ring stays reachable within your hours (or the time-crunched week)
    target = doneTrainTss + plannedTss + commuteWk; trainTarget = Math.max(0, target - commuteWk);
  }
  if (SP === 'running') {                     // B85: the planner's shared notes in running words
    const rw = t => typeof t === 'string' ? _runWords(t) : t;
    for (let i = 0; i < why.length; i++) why[i] = rw(why[i]);
    for (let i = 0; i < notes.length; i++) notes[i] = rw(notes[i]);
    for (let i = 0; i < changes.length; i++) changes[i] = rw(changes[i]);
    for (const k of Object.keys(adj)) adj[k] = rw(adj[k]);
  }
  const short = _shortCopy({ c, days, todayIdx, firstPlan, fin, ill, cap, role, ER, adj, rx, condIdx, R, lvl, src, fT, tagTxt, softened, CR, plan, dayName, offTxt });
  const feedback = {
    feel: fT ? { value: +fT.value, label: FEEL[fT.value] || null, tags: fT.tags || [], text: feelTxt,
                 chip: (fT.tags || []).filter(t => TAG_SHORT[t]).map(t => TAG_SHORT[t]).join(', ') || FEEL[fT.value] || '' } : null,
    sick: FB.open ? { since: FB.open.start, sinceLabel: _fmtDay(FB.open.start), severity: FB.open.sev } : null,
    illToday: illToday || null,
    coreTarget: FB.coreTarget, coreDone: coreDone.size, corePlanned: coreDays.size,
    pattern: FB.pattern,
  };
  const dist = _dist(c, fin, firstPlan, doneTrain, STY);        // B80: planned intensity distribution
  return { type, why, notes, target, trainTarget, commuteWk, doneTss, doneTrainTss, plannedTss, plan, ranRecently, readiness: R,
           dist, style: STY, crunch: crunchOn, rhythm: RH, venue: VN,
           changes, feedback, raceWeek: wp && wp.key === 'race', ftpTest: testPlaced, short,
           // season plan (B59): what shaped this week, for model.season
           wpKey: wp ? wp.key : null, wpEv: wp ? wp.ev : null, keysLeft: keys.slice(),
           fit: fitTo, rampCapped,
           user: { easy: userEasy, reentry: reentryOn ? reentry : null, illReentry, blocked: blockedN, hours: hoursCut, longDay: FB.longDay, moves: userMoves,
                   off: Object.fromEntries(Object.keys(offTxt).map(i => [days[i], offTxt[i]])) } };
}


// An event as it appears in the model (upcoming list, phase banner, day card).
function _evOut({ e, m }) {
  const today = _evOut.today;
  const d = _span(today, e.date), ctl = _evOut.ctl;
  return { id: e.id, date: e.date, label: _fmtDay(e.date), name: e.name, priority: e.prio, sport: e.sport, sportLabel: EV_LABEL[e.sport],
           hours: e.hours, dur: _fmtH(e.hours * 3600), estimated: e.est, distanceKm: e.km, elevationM: e.elev, notes: e.notes,
           tss: e.tss, daysTo: d, weeksTo: d >= 0 ? Math.ceil(d / 7) : null, past: d < 0,
           taperDays: e.prio === 'A' ? _taperDays(e) : e.prio === 'B' && m.mode === 'normal' ? _miniTaper(e) : 0,
           recoveryDays: m.mode === 'easy' ? 0 : m.mode === 'taper' ? 1 : _recDays(e, ctl),
           mode: m.mode, conflictWith: m.a ? m.a.name : null, fuel: _fuel(e), raceDistance: e.raceDistance || undefined };
}

// ── Short copy for the first screen (UX 2) ────────────────────────────────────
// Next to the long texts (kept for the detail sheets) the model carries short variants, with fixed maximum lengths
// (tests/test_coach_copy.mjs checks them on every scenario):
//   todayCard {headline <= 40, reason <= 90, chips[] <= 40 each, next {weekday, title <= 40, sub <= 60}}
//     (todayCard, not today: model.today is the ISO date that the apps already decode as a String)
//   plan.days[].sess.why <= 90 (one sentence: cause, then action), compliance.short <= 60, ftpInfo.short <= 40,
//   weeks[].chips[] <= 40, phase.short <= 40, insights[] {key, level, title <= 28, text <= 90, route}
// Rules: no jargon in headlines, "40 min" (never 40′), no nested brackets, no medical claims, at most one number per sentence.
const _CORE_ITEMS = ['hrv7', 'hrv', 'rhr', 'sleep'];
// The one-line cause of a reduced readiness reaction: what the athlete said, or the weakest recovery signal
function _causeShort(R, src, fT, tagTxt, softened) {
  if (softened) return 'Signals look off, but the data is thin.';
  const feel = fT ? (tagTxt.length ? tagTxt.join(' and ') : `feel ${FEEL[fT.value] || 'off'}`) : '';
  if (src === 'feel' || src === 'both') return _clip(`You said you ${feel}.`, 60);
  if (src === 'conflict') return `You feel ${FEEL[fT.value]}, but recovery signals are down.`;
  const bad = (R.items || []).filter(i => _CORE_ITEMS.includes(i.key) && (i.level === 'a' || i.level === 'r'));
  const grp = [...new Set(bad.map(i => i.key === 'hrv7' ? 'hrv' : i.key))];             // the 7-day and the daily HRV are one signal
  if (grp.length === 1) {
    const i = bad.find(x => (x.key === 'hrv7' ? 'hrv' : x.key) === grp[0]);
    return i.key === 'sleep' ? `Sleep was ${i.value}.` : i.key === 'rhr' ? 'Resting heart rate is up.' : 'HRV is below your normal range.';
  }
  if (grp.length === 2) return `${grp.map(k => ({ sleep: 'Sleep', hrv: 'HRV', rhr: 'Resting heart rate' })[k]).join(' and ')} are off.`;
  if (!bad.length && (R.items || []).some(i => ['resp', 'temp', 'sleepq'].includes(i.key) && i.level === 'a'))
    return 'Breathing, temperature or sleep differ from your usual.';
  return 'Recovery signals are down.';
}
// E: the planner's state at the end of _coachPlan. Returns {why[i], today {headline, reason, chips}, cond}
function _shortCopy(E) {
  const { c, days, todayIdx, firstPlan, fin, ill, cap, role, ER, adj, rx, condIdx, R, lvl, src, fT, tagTxt, softened, CR, plan, dayName } = E;
  const off = E.offTxt || {};
  const hr = !!c._hr, L = _lthr(c);
  const nextKey = i => {                                   // the next key session (or test) within 3 days after day i
    for (let k = i + 1; k < Math.min(7, i + 4); k++) {
      const s = fin[k];
      if (s && s.key && !s.test && ill[k] !== 'body') return { k, name: _KEY_SHORT[s.base], when: k === i + 1 ? "tomorrow's" : `${dayName(days[k])}'s` };
    }
    return null;
  };
  const soft = !!(rx && rx.kind === 'softened');
  const cause = (lvl && lvl !== 'g') || soft ? _causeShort(R, src, fT, tagTxt, soft) : null;
  const raceName = i => (ER.R[i] && ER.R[i].ev ? ER.R[i].ev.name : 'the race');
  // a race role only counts while the session is still the one the role planned (an opener moved to another day is no longer "opener")
  const roleOf = i => {
    const r = role(i), s = fin[i];
    if (!r || !s) return null;
    const ok = { race: s.race, opener: s.base === 'PRE', rest: s.base === 'REST', easy: s.base === 'END', tkey: s.key, recovery: s.base === 'REC' || s.base === 'RECR' || s.base === 'END' || s.base === 'ENDR' }[r.role];
    return ok ? r : null;
  };
  const DEF = {
    REC: 'Very easy spin to loosen the legs.', END: 'Steady endurance builds your aerobic base.',
    LONG: 'Long and steady: endurance for the season.', VO2: 'Short hard efforts to lift your top-end power.',
    THR: 'Efforts at threshold raise the power you can hold.', SST: 'Long steady efforts just below threshold build stamina.',
    OPEN: 'Short efforts keep your legs sharp.', PRE: 'Openers: sharp legs for race day.', REST: 'Rest day: let the training sink in.',
    GRV: 'Race-like surges and torque build fatigue resistance for gravel.',
  };
  const why = days.map((d, i) => {
    const s = fin[i];
    if (!s || i < firstPlan) return null;
    const nk = nextKey(i);
    // 1. illness and race days: fixed wording
    if (ill[i] === 'body') return 'No training with fever or chest symptoms. Rest until you feel well.';
    if (ill[i] === 'neck') return s.race ? 'Cold symptoms: only start if you feel fine on race morning.' : 'Cold symptoms: an easy spin at most. Stop if you feel worse.';
    if (ill[i] === 'return') return 'Getting back after being ill: keep it easy.';
    const r = roleOf(i);
    if (r && s.race) return r.m && r.m.mode === 'easy' ? 'Ride it easy: your A race comes first.' : 'Race day: warm up well and start controlled.';
    if (r) {
      if (r.role === 'opener') return 'Openers keep your legs sharp for the race.';
      if (r.role === 'rest') return r.post ? 'Rest day after the race.' : "Rest day: the race comes first.";
      if (r.role === 'easy') return 'Short and easy ahead of the race.';
      if (r.role === 'recovery') return `Easy recovery after the race, day ${r.k} of ${r.n}.`;
      if (r.role === 'tkey') return 'Short and sharp: intensity stays, volume drops.';
    }
    if (cap[i] === 0) return off[i] || 'No time today: rest day.';
    // 2. today's readiness reaction: cause, then action
    if (i === todayIdx && rx && cause) {
      const kn = rx.key ? _KEY_SHORT[rx.key] : null;
      if (rx.kind === 'race') return _clip(`${cause} Start easy and decide after 20 min.`, 90);
      if (rx.kind === 'moved') return _clip(`${cause} The ${kn} moves to ${dayName(days[rx.to])}.`, 90);
      if (rx.kind === 'nomove') return _clip(`${cause} Easy spin or rest; the ${kn} waits.`, 90);
      if (rx.kind === 'rec') return _clip(`${cause} Easy spin or rest instead.`, 90);
      if (rx.kind === 'easyok') return _clip(`${cause} ${s.base === 'REST' ? 'Rest suits' : 'Easy suits'} today. Prioritise sleep.`, 90);
      if (rx.kind === 'keyreduced') return _clip(`${cause} Do it, but cut the main set by a third.`, 90);
      if (rx.kind === 'easyreduced')
        return _clip(s.base === 'REC' && nk ? `${cause} Spin easy, 90+ rpm, so ${nk.when} ${nk.name} session lands.`
                                            : `${cause} Keep it easy, and short if your legs feel heavy.`, 90);
      if (rx.kind === 'softened') return _clip(`${cause} The plan stays; go by feel.`, 90);
    }
    // 3. a fixed adjustment of the day: its first sentence, when it is short and plain
    if (s.capNote && s.capNote.length <= 90 && !/\(/.test(s.capNote)) return s.capNote;
    if (s.test) return 'FTP test: your estimate is a guess, a real number sets your targets.';
    if (condIdx === i) return 'Only if you wake up fresh. We re-check that morning.';
    if (rx && rx.kind === 'moved' && rx.to === i) return i === todayIdx + 1 ? 'Moved from today. Only if you wake up fresh.' : 'Moved here from today to keep your week on track.';
    const a1 = _firstSentence(adj[i]);
    if (a1 && a1.length <= 90 && !/[()]/.test(a1) && !/^(Readiness|You said|Your last easy)/.test(a1) && !/^Only if/.test(a1)) return a1;
    // 4. the default reason of the session, tied to the next key session on easy days
    if ((s.base === 'REC' || s.base === 'END') && nk && !s.key) return _clip(`${s.base === 'REC' ? 'Easy spin' : 'Keep it steady'} so ${nk.when} ${nk.name} session lands.`, 90);
    if (s.base === 'LONG' && s.lateRace) return 'Efforts late in a long ride: power when you are tired.';
    return DEF[s.base] || null;
  });
  const cond = new Set();
  if (condIdx != null) cond.add(condIdx);
  if (rx && rx.kind === 'moved') cond.add(rx.to);

  // today: headline (<= 40, a decision, no jargon), reason (the session's why), target and caution chips
  const s = todayIdx >= firstPlan ? fin[todayIdx] : null, p = plan[todayIdx];
  let headline = null, reason = null, chips = [];
  if (s) {
    reason = why[todayIdx];
    const rr = roleOf(todayIdx), kn = _KEY_SHORT[s.base];
    if (ill[todayIdx] === 'body') headline = "Rest: you said you're sick.";
    else if (ill[todayIdx] === 'neck') headline = "Go easy: you said you're sick.";
    else if (ill[todayIdx] === 'return') headline = 'Ease back in after being sick.';
    else if (s.race) headline = `Race day: ${_clip(raceName(todayIdx), 28)}`;
    else if (rr && rr.role === 'easy') headline = 'Short and easy before the race.';
    else if (rr && rr.role === 'recovery') headline = 'Easy recovery after the race.';
    else if (rr && rr.role === 'tkey') headline = 'Short and sharp: keep the intensity.';
    else if (s.base === 'REST') headline = cap[todayIdx] === 0 ? (off[todayIdx] ? _clip(off[todayIdx].replace('no training planned', 'no training today'), 40) : 'No time today: rest day.') : rr && rr.role === 'rest' ? (rr.post ? 'Rest day after the race.' : 'Rest day before the race.') : 'Rest day. Sleep is training too.';
    else if (s.base === 'PRE' || s.base === 'OPEN') headline = 'Short and sharp: openers today.';
    else if (s.base === 'PRER' || s.base === 'OPENR') headline = 'Easy run with strides today.';            // B85 runs
    else if (s.base === 'RECR') headline = rx && rx.kind === 'moved' ? `Easy jog: ${_KEY_SHORT[rx.key]} moves to ${_fmtDay(days[rx.to], 'wd')}.` : 'Easy jog or rest today.';
    else if (s.base === 'LONGR') headline = 'Long run: keep it easy.';
    else if (s.base === 'ENDR') headline = 'Easy run: conversational pace.';
    else if (s.test) headline = 'Test day: find your FTP.';
    else if (s.key) headline = rx && rx.kind === 'keyreduced' ? 'Do it, but cut the main set.' : `Go: ${s.short ? 'short ' : ''}${kn} day.`;
    else if (s.base === 'REC') headline = rx && rx.kind === 'moved' ? `Easy spin: ${_KEY_SHORT[rx.key]} moves to ${_fmtDay(days[rx.to], 'wd')}.`
                                        : rx && (rx.kind === 'rec' || rx.kind === 'nomove') ? 'Easy spin or rest today.' : 'Easy day: keep it light.';
    else if (s.base === 'LONG') headline = 'Long ride: keep it steady.';
    else headline = rx && rx.kind === 'easyreduced' ? 'Easy ride: keep it light.' : 'Ride steady: endurance day.';
    // target chips: power and heart rate (heart rate first in heart-rate mode), then cautions, core, fuel
    const pwT = !s.pw ? null : s.test ? `Open near ${(s.pw.match(/near (\d+ W)/) || [])[1] || '—'}` : s.race ? `Average ≈ ${(s.pw.match(/≈ (\d+ W)/) || [])[1] || '—'}` : `Power ${s.pw}`;
    const hrT = s.hr ? `HR ${s.hr}` : null;
    chips = s.sport === 'run' ? [s.pace ? `Pace ${s.pace}` : null, hrT].filter(Boolean) : (hr ? [hrT, pwT] : [pwT, hrT]).filter(Boolean);
    if (s.cadence) chips.push(`Cadence ${s.cadence}`);                      // B78: low-cadence torque
    const easyCap = CR && CR.easy && ['END', 'LONG', 'REC'].includes(s.base) && adj[todayIdx] && adj[todayIdx].includes(CR.easy);
    if (easyCap) chips.push(`Last ride too hard · stay under ${hr ? `${Math.round(L * (s.base === 'REC' ? 0.81 : 0.89)) + (s.base === 'REC' ? 2 : 0)} bpm` : `${Math.round(c.ftp * (s.base === 'REC' ? 0.55 : 0.75))} W`}`);
    if (s.reduced) chips.push('Main set cut by a third');
    if (s.short && s.key && !s.test) chips.push('Short version');
    if (p && p.extra) chips.push(`Core · ${p.extra.dur} min`);
    if (s.fuel && s.fuel.carbs && !/^No food/.test(s.fuel.carbs) && `Fuel: ${s.fuel.carbs}`.length <= 40) chips.push(`Fuel: ${s.fuel.carbs}`);
    chips = chips.map(t => _clip(t, 40)).slice(0, 4);
  }
  // morning brief (B14 v2): what changed today and why, read by _brief
  const bx = { rx, src, ill: ill[todayIdx] || null, off: todayIdx >= firstPlan && cap[todayIdx] === 0, capNote: s && s.capNote || null, soft };
  return { why, cond, today: { headline, reason, chips }, brief: bx };
}

// What needs attention, ranked red before amber, at most 3 (UX 2). Each insight names the detail sheet that holds the substance.
function _insights(o) {
  const { c, d6, mixLevel, R, TRM, FI, ftpDay, COMP, planDays } = o, out = [];
  if (d6.low != null && mixLevel !== 'g') {
    const cap = c._hr ? `${Math.round(_lthr(c) * 0.89)} bpm` : `${Math.round(c.ftp * 0.75)} W`;
    if (d6.mid > 0.20) out.push({ key: 'mix', level: mixLevel, title: 'Too much grey zone', text: `${_pct(d6.mid)} of 6 weeks in Z3 (aim for 10%). Keep easy days under ${cap}.`, route: 'form' });
    else if (d6.high > 0.15) out.push({ key: 'mix', level: mixLevel, title: 'Too much hard riding', text: `${_pct(d6.high)} of 6 weeks in Z4 and up (aim for 10%). Keep easy days easy.`, route: 'form' });
    else out.push({ key: 'mix', level: mixLevel, title: 'Easy share is low', text: `Only ${_pct(d6.low)} of 6 weeks was easy riding (aim for 80%). Keep easy days under ${cap}.`, route: 'form' });
  }
  if (R.hasData && R.items.some(i => ['resp', 'temp', 'sleepq'].includes(i.key) && i.level === 'a'))
    out.push({ key: 'strain', level: 'a', title: 'Body signals differ', text: 'Breathing, temperature or sleep differ from your usual.', route: 'readiness' });
  if (TRM && TRM.warning) {
    const nm = { hrv: 'HRV', rhr: 'resting HR', sleep: 'sleep' }, ks = (TRM.warning.keys || []).map(k => nm[k] || k);
    out.push({ key: 'trends', level: 'a', title: 'Recovery trends slipping', text: `${ks.slice(0, -1).join(', ')}${ks.length > 1 ? ' and ' : ''}${ks[ks.length - 1]} are moving the wrong way.`.replace(/^./, ch => ch.toUpperCase()), route: 'trends' });
  }
  if (FI && FI.source === 'auto' && FI.confidence === 'low') {
    const ago = FI.ageText ? `Your last hard effort was ${FI.ageText}.` : 'Your FTP is a guess.';
    out.push({ key: 'ftp', level: 'a', title: 'FTP test due', route: 'ftp',
               text: ftpDay ? `${ago} A 20 min test is planned on ${ftpDay}.` : `${ago} A 20 min test would reset your targets.` });
  }
  const miss = (COMP.sessions || []).filter(r => r.key && _noWork(r.status));
  if (miss.length) {
    const inWeek = new Set(planDays.map(p => p.date)), r = miss[0], dt = r.date || r.plannedDate;
    const nm = _KEY_SHORT[r.code] || 'key', run = r.sport === 'run';
    out.push(miss.length > 1
      ? { key: 'missed', level: 'a', title: 'Key sessions off plan', text: `${miss.length} key sessions were not done as planned. Don't chase them.`, route: 'week' }
      : { key: 'missed', level: 'a', title: r.status === 'tooeasy' ? 'Key session too easy' : 'Key session missed', route: inWeek.has(dt) ? `day:${dt}` : 'week',
          text: run ? (r.status === 'tooeasy' ? `The run on ${_fmtDay(dt)} was too easy for the key session. Don't chase it.` : `No key run on ${_fmtDay(r.plannedDate)}. Don't chase it.`)
            : r.status === 'tooeasy' ? `The ride on ${_fmtDay(dt)} was too easy for ${nm}. Don't chase it.` : `No ${nm} session on ${_fmtDay(r.plannedDate)}. Don't chase it.` });
  }
  const rank = { r: 0, a: 1 };
  return out.map((x, i) => ({ x, i })).sort((p, q) => rank[p.x.level] - rank[q.x.level] || p.i - q.i).map(o2 => o2.x).slice(0, 3);
}

// Week-row chips: only the findings that need attention, red first, at most 4. A chip that the week before already
// showed (same finding) is left out, so the rows show what changed instead of repeating one flag six times.
function _weekChipsRaw(w) {
  const k = [];
  const add = (key, level, text) => k.push({ key, level, text });
  if (w.dCtl != null) { if (w.dCtl > 7) add('ramp', 'r', 'Ramp too steep'); else if (w.dCtl < -2) add('fit', 'a', `Fitness ${_sgn(w.dCtl, 0)}`); }
  if (w.acwr != null) { if (w.acwr > 1.5) add('load', 'r', 'Load spike'); else if (w.acwr > 1.3) add('load', 'a', 'Load rising fast'); else if (w.acwr < 0.8) add('load', 'a', 'Light week'); }
  if (w.low != null) {
    if (w.mid > 0.25) add('mix', 'r', `Grey zone ${_pct(w.mid)}`);
    else if (w.low < 0.70) add('mix', 'a', `Easy share ${_pct(w.low)}`);
    else if (w.high < 0.05 && w.sessions >= 3) add('mix', 'a', 'No intensity');
  }
  if (w.sleepAvg != null && w.sleepAvg < 6.5) add('sleep', 'a', `Sleep ${w.sleepAvg.toFixed(1)} h`);
  if (w.hrvZ != null) { if (w.hrvZ < -1) add('hrv', 'r', 'HRV well below normal'); else if (w.hrvZ < -0.5) add('hrv', 'a', 'HRV below normal'); }
  if (!w.partial) {
    if (w.keys === 0) add('keys', 'a', 'No key session'); else if (w.keys > 3) add('keys', 'r', `${w.keys} key sessions`);
    if (w.longest < 2 * 3600) add('long', 'a', 'No 2 h ride');
    if (w.coreTarget > 0 && w.core === 0) add('core', 'a', 'No core');
    if (w.restDays === 0) add('rest', 'r', 'No rest day');
    if (w.monotony != null) { if (w.monotony > 2) add('mono', 'r', 'Days too similar'); else if (w.monotony > 1.5) add('mono', 'a', 'Little hard-easy contrast'); }
  }
  return k;
}

// ── Running and sport mode (B85, B17) ─────────────────────────────────────────
// Setting 'sport': cycling (default: the plan as before), running (run-only weeks) or both (bike + run in one
// combined weekly load budget). Everything sport-specific is kept per family (SPORT_FAMS: thresholds, zones, load,
// session library, progression ladders), so a swim family can be added next to bike and run later.
// Run threshold pace (s/km): the setting 'runpace' > Strava best efforts of the last 180 days (coach.json runBest,
//   [date, '5k'|'10k'|'hm'|'m', seconds]) converted to the pace you could hold for about 60 min (Riegel, exponent 1.06;
//   the fastest one counts) > an estimate from your runs with heart rate (pace on the flat × heart-rate intensity
//   against run LTHR, median of the 3 fastest) > none (targets by heart rate and feel only).
// Run LTHR: the highest average heart rate of a 20–75 min run in the last 90 days when it reaches 98 % of the bike LTHR
//   (at most bike LTHR + 12 and 97 % of max HR); otherwise bike LTHR + 5 (runners use more muscle, HR runs higher).
// Run load: rTSS = hours × IF² × 100 with IF = threshold pace / graded pace (normalised graded pace a.ngp when the
//   activity has it, else average pace with 0.5 km added per 100 m climbed); trail runs and runs without distance use
//   hrTSS from run LTHR. In running and both mode these replace the export's bike-based numbers for runs (and the load
//   series moves by the difference); cycling mode keeps its numbers and only reports the run family next to it.
const SPORT_FAMS = ['bike', 'run'];                             // swim: a third family later
const SPORT_LABEL = { cycling: 'Cycling', running: 'Running', both: 'Bike and run' };
const RUN_TYPES = ['Run', 'TrailRun', 'VirtualRun'];
const _isRun = a => RUN_TYPES.includes(a.sport_type);
const RUN_KM = { '5k': 5, '10k': 10, hm: 21.0975, m: 42.195 };
const _riegel60 = (km, s) => 3600 / (km * Math.pow(3600 / s, 1 / 1.06));        // s/km you could hold for 60 min
const _clock = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`; };
const _paceTxt = s => { s = Math.round(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const RUN_PACE_SRC = { override: 'set manually', 'best-efforts': 'from your best efforts', 'hr-estimate': 'estimated from heart rate' };
const RUN_LTHR_SRC = { runs: 'from your hardest runs', 'from-bike': 'bike threshold HR + 5' };
function _runThr(c, today, P) {
  const bikeL = P.L || _lthr(c), mx = c.max_hr || 190, rest = c.rest_hr || 50;
  const runs = (c.activities || []).filter(a => _isRun(a) && a.kind !== 'commute' && a.date >= _addDays(today, -90) && a.date <= today);
  const top = runs.filter(a => a.hr && a.mt >= 1200 && a.mt <= 4500).map(a => a.hr).sort((x, y) => y - x)[0];
  const [lthr, lthrMethod] = top && top >= bikeL * 0.98 ? [Math.round(Math.min(top, bikeL + 12, mx * 0.97)), 'runs']
                                                        : [Math.round(Math.min(bikeL + 5, mx * 0.95)), 'from-bike'];
  let pace = null, method = null, confidence = null, source = null;
  if (P.runPace) [pace, method, confidence] = [P.runPace, 'override', 'high'];
  else {
    const rb = (c.runBest || []).filter(r => Array.isArray(r) && RUN_KM[r[1]] && r[2] > 0 && r[0] >= _addDays(today, -180) && r[0] <= today)
      .map(r => ({ date: r[0], dist: r[1], seconds: r[2], p: _riegel60(RUN_KM[r[1]], r[2]) })).sort((x, y) => x.p - y.p);
    if (rb.length) {
      const b = rb[0];
      [pace, method, confidence] = [Math.round(b.p), 'best-efforts', b.date >= _addDays(today, -60) ? 'high' : 'medium'];
      source = { date: b.date, dist: b.dist, seconds: b.seconds, time: _clock(b.seconds) };
    } else {
      const est = runs.filter(a => a.hr && a.dist >= 3 && a.mt >= 900 && a.sport_type !== 'TrailRun').map(a => {
        const f = (a.hr - rest) / Math.max(1, lthr - rest);
        return f >= 0.7 && f <= 1.05 ? a.mt / (a.dist + 0.005 * (a.elev || 0)) * f : null;
      }).filter(x => x).sort((x, y) => x - y);
      if (est.length) [pace, method, confidence] = [Math.round(_median(est.slice(0, 3))), 'hr-estimate', 'low'];
    }
  }
  if (pace != null) pace = Math.max(150, Math.min(600, pace));
  return { pace, method, confidence, source, lthr, lthrMethod, rest };
}
// rTSS (pace) or hrTSS (heart rate) of one run; null when neither works (the export's number stays)
function _runTss(a, RT) {
  const h = (a.mt || 0) / 3600;
  if (!h) return null;
  if (RT.pace && a.sport_type !== 'TrailRun' && (a.ngp > 0 || a.dist >= 1)) {
    const p = a.ngp > 0 ? a.ngp : a.mt / (a.dist + 0.005 * (a.elev || 0));
    const IF = Math.max(0.3, Math.min(1.3, RT.pace / p));
    return { tss: +(h * IF * IF * 100).toFixed(1), if: +IF.toFixed(3), method: 'pace' };
  }
  if (a.hr) {
    const IF = Math.max(0, Math.min(1.2, (a.hr - RT.rest) / Math.max(1, RT.lthr - RT.rest)));
    return { tss: +(h * IF * IF * 100).toFixed(1), if: +IF.toFixed(3), method: 'hr' };
  }
  return null;
}
// Once per coach object, before anything else of the model: the sport, the run thresholds and (running / both) the run
// load in place of the export's numbers. Copies of c (compliance re-runs, season weeks) carry the result.
function _sportPrep(c, today) {
  const P = _prefs(c);
  c._sport = P.sport;
  c._rt = _runThr(c, today, P);
  if (c._sport === 'cycling' || c._sportDone || !c.activities || !c.series || !c.series.length) return;
  const delta = {};
  c.activities = c.activities.map(a => {
    if (!_isRun(a)) return a;
    const r = _runTss(a, c._rt);
    if (!r) return a;
    delta[a.date] = (delta[a.date] || 0) + r.tss - (a.tss || 0);
    return { ...a, tss0: a.tss, tss: r.tss, if: r.if, method: r.method === 'pace' ? 'pace' : 'hr' };
  });
  const kC = 1 - Math.exp(-1 / 42), kA = 1 - Math.exp(-1 / 7);
  let dc = 0, da = 0;
  c.series = c.series.map(x => {
    const t = delta[x.date] || 0;
    dc += kC * (t - dc); da += kA * (t - da);
    return t || dc || da ? { ...x, tss: +(x.tss + t).toFixed(1), train: +((x.train || 0) + t).toFixed(1), ctl: +(x.ctl + dc).toFixed(2), atl: +(x.atl + da).toFixed(2) } : x;
  });
  c._sportDone = true;
}
// Per-family load (model.load): EWMA fitness / fatigue per sport from the activities, seeded at the window start with
// the combined fitness split by each sport's share of the first 28 days; combined = the plan's series.
function _sportLoad(c, S, acts) {
  const w0 = c.window_start, seed = S.byDate[_addDays(w0, -1)] || S.s[0];
  const fam = a => _isRun(a) ? 'run' : _isBike(a) ? 'bike' : null;
  const tssOf = a => fam(a) === 'run' && c._sport === 'cycling' ? ((_runTss(a, c._rt) || {}).tss ?? a.tss) : a.tss;
  const day = { bike: {}, run: {} }, first = { bike: 0, run: 0, all: 0 };
  acts.forEach(a => {
    const f = fam(a), t = tssOf(a) || 0;
    if (a.date < w0 || a.date > S.today) return;
    if (a.date < _addDays(w0, 28)) { first.all += t; if (f) first[f] += t; }
    if (f) day[f][a.date] = (day[f][a.date] || 0) + t;
  });
  const kC = 1 - Math.exp(-1 / 42), kA = 1 - Math.exp(-1 / 7), mon = _mondayOf(S.today);
  const out = {};
  const now = S.byDate[S.today];
  out.combined = { ctl: +now.ctl.toFixed(1), atl: +now.atl.toFixed(1), tsb: +(now.ctl - now.atl).toFixed(1) };
  for (const f of SPORT_FAMS) {
    const sh = first.all > 0 ? first[f] / first.all : 0;
    let ctl = seed.ctl * sh, atl = seed.atl * sh, ctl7 = null;
    for (let d = w0; d <= S.today; d = _addDays(d, 1)) {
      const t = day[f][d] || 0;
      ctl += kC * (t - ctl); atl += kA * (t - atl);
      if (d === _addDays(S.today, -7)) ctl7 = ctl;
    }
    const mins = from => acts.filter(a => fam(a) === f && a.kind !== 'commute' && a.date >= from && a.date <= _addDays(from, 6)).reduce((x, a) => x + (a.mt || 0) / 60, 0);
    const prev = [1, 2, 3, 4].map(k => mins(_addDays(mon, -7 * k)));
    out[f] = { ctl: +ctl.toFixed(1), atl: +atl.toFixed(1), tsb: +(ctl - atl).toFixed(1), ramp7: ctl7 != null ? +(ctl - ctl7).toFixed(1) : null,
               weekMin: Math.round(mins(mon)), avgWeekMin: Math.round(prev.reduce((x, v) => x + v, 0) / 4), lastWeekMin: Math.round(prev[0]) };
  }
  return out;
}
// Pace zones (fractions of threshold speed; pace = threshold pace / fraction) and run HR zones (% of run LTHR)
const RUN_PACE_Z = [['Z1', 'Recovery', null, 0.78], ['Z2', 'Easy', 0.78, 0.88], ['Z3', 'Tempo', 0.88, 0.95], ['Z4', 'Threshold', 0.95, 1.01],
                    ['Z5', 'VO2max', 1.01, 1.11], ['Z6', 'Speed', 1.11, null]];
const RUN_HR_Z = [['Z1', null, 0.85], ['Z2', 0.85, 0.89], ['Z3', 0.90, 0.94], ['Z4', 0.95, 1.00], ['Z5', 1.00, null]];
function _runZones(RT) {
  const T = RT.pace, L = RT.lthr, b = x => Math.round(L * x);
  return {
    pace: T ? RUN_PACE_Z.map(([z, label, lo, hi]) => [z, lo == null ? `≥ ${_paceTxt(T / hi)} /km` : hi == null ? `≤ ${_paceTxt(T / lo)} /km` : `${_paceTxt(T / hi)}–${_paceTxt(T / lo)} /km`, label]) : [],
    hr: RUN_HR_Z.map(([z, lo, hi]) => [z, lo == null ? `< ${b(hi)}` : hi == null ? `> ${b(lo)}` : `${b(lo)}–${b(hi)}`]),
  };
}
// Run session library with progression ladders (the B76 framework): steps { lv, reps, onS | m (metres a rep), offS,
// p / lo / hi (fractions of threshold speed), sub? }. Distance reps take their time from your threshold pace.
const _RS = (lv, reps, on, off, p, lo, hi, x) => ({ lv, reps, onS: Math.round(on * 60), offS: Math.round(off * 60), p, lo, hi, ...(x || {}) });
const _RV = (lv, reps, m, off) => _RS(lv, reps, m / 250, off, 1.06, 1.03, 1.10, { m });       // nominal 4:10 /km when there is no pace
const _RT = (lv, reps, on, off) => _RS(lv, reps, on, off, 0.99, 0.97, 1.01);
const _RP = (lv, reps, on, off) => _RS(lv, reps, on, off, 0.91, 0.88, 0.94);
const _RH = (lv, reps, on, off) => _RS(lv, reps, on, off, 1.10, 1.08, 1.12, { hill: true });   // effort equivalent (B91: no pace target on hills)
const RUN_LADDER = {
  RVO2: [_RS(1, 2, 8, 3, 1.10, 1.06, 1.14, { sub: { n: 8, aS: 30, aP: 1.10, bS: 30, bP: 0.70, kind: '3030' } }), _RV(2, 5, 800, 2), _RV(3, 6, 800, 2),
         _RV(4, 4, 1000, 2.5), _RV(5, 5, 1000, 2.5), _RV(6, 4, 1200, 3), _RV(7, 6, 1000, 2.5), _RV(8.5, 5, 1200, 3), _RV(10, 6, 1200, 3)],
  RTHR: [_RT(1, 3, 8, 2), _RT(2, 3, 10, 2), _RT(3, 4, 8, 2), _RT(4, 4, 10, 2), _RT(5, 3, 12, 2), _RT(6, 2, 15, 3), _RT(8, 2, 18, 3), _RT(10, 2, 20, 3)],
  RTMP: [_RP(1, 1, 20, 0), _RP(2, 1, 25, 0), _RP(3, 1, 30, 0), _RP(4, 1, 35, 0), _RP(5, 2, 20, 3), _RP(6, 1, 40, 0), _RP(8, 1, 45, 0), _RP(10, 2, 25, 3)],
  RHIL: [_RH(1, 6, 1, 2), _RH(2, 8, 1, 2), _RH(3, 6, 1.5, 2.5), _RH(4, 8, 1.5, 2.5), _RH(5, 6, 2, 3), _RH(6, 8, 2, 3), _RH(8, 6, 3, 4), _RH(10, 8, 3, 4)],
  RLONG: [[1, 60], [2, 70], [3, 80], [4, 90], [5, 90, 10, 'fast'], [6, 100], [7, 105, 15, 'progression'], [8, 120], [9, 120, 20, 'fast'], [10, 135, 20, 'fast']]
    .map(([lv, dur, min, kind]) => ({ lv, dur, ...(min ? { late: { min, kind, p: 0.91, lo: 0.88, hi: 0.94 } } : {}) })),
};
const RUN_FAMS = ['RVO2', 'RTHR', 'RTMP', 'RHIL', 'RLONG'];
const RUN_FAM_NAME = { RVO2: 'VO2max', RTHR: 'Threshold', RTMP: 'Tempo', RHIL: 'Hills', RLONG: 'Long run' };
const RUN_KEYC = ['RVO2', 'RTHR', 'RTMP', 'RHIL'];
// running mode: the plan's bike codes become run sessions; both mode uses the run codes themselves
const RUN_OF = { END: 'ENDR', LONG: 'LONGR', REC: 'RECR', OPEN: 'OPENR', PRE: 'PRER', VO2: 'RVO2', THR: 'RTHR', SST: 'RTMP', AN: 'RHIL', GRV: 'RHIL' };
const _isRunCode = code => /^(ENDR|LONGR|RECR|OPENR|PRER|RVO2|RTHR|RTMP|RHIL)\d*$/.test(code);
function _runIdx(fam, level, maxDur) {
  let i = 0;
  RUN_LADDER[fam].forEach((s, j) => { if (s.lv <= level + 1e-9 && (maxDur == null || s.dur == null || s.dur <= maxDur)) i = j; });
  return i;
}
const _runLabel = (fam, s) => {
  if (fam === 'RLONG') return _fmtH(s.dur * 60) + (s.late ? ` + ${s.late.min} min ${s.late.kind === 'fast' ? 'fast finish' : 'progression'}` : '');
  const B = s.blocks, u = s.sub, len = x => x.m ? `${x.m} m` : _secTxt(x.onS), rp = x => x.reps > 1 ? `${x.reps} × ` : '';   // B91: every format
  if (B) {
    const L = B.some(x => x.m) ? `${B.map(x => x.m).join('-')} m` : `${B.map(x => x.onS / 60).join('-')} min`;
    if (s.bk === 'pyr') return `${L} pyramid`;
    if (s.bk === 'hpyr') return `${B.map(x => x.onS).join('-')} s hill pyramid`;
    if (s.bk === 'sets') return `${B.length} × ${B[0].reps} × ${B[0].m} m`;
    if (s.bk === 'vdesc' || s.bk === 'tdesc' || s.bk === 'cdesc') return L;
    if (s.bk === 'spr') return `${B[0].reps} × ${B[0].onS} s sprints + ${B[1].reps} × ${_secTxt(B[1].onS)}`;
    return `${rp(B[0])}${len(B[0])} + ${B[1].reps} × ${len(B[1])}`;                 // mixed set, fast finish, tempo and strides
  }
  if (u) {
    if (u.kind === '3030' || u.kind === '6060') return `${s.reps} × ${u.n} × ${u.aS}/${u.bS} s`;
    if (u.kind === 'rou') return `${rp(s)}${_secTxt(s.onS)} over-unders`;
    if (u.kind === 'ralt' || u.kind === 'rmp') return `${rp(s)}${_secTxt(s.onS)} alternating`;
    if (u.kind === 'rflt') return `${rp(s)}${u.n} × ${u.aS}/${u.bS} s float`;
    if (u.kind === 'rfart') return `${rp(s)}${_secTxt(s.onS)} with pickups`;
    if (u.kind === 'circ') return `${s.reps} hill circuits`;
    return `${rp(s)}${_secTxt(s.onS)} building up`;
  }
  return s.m ? `${s.reps} × ${s.m} m` : s.reps > 1 ? `${s.reps} × ${_secTxt(s.onS)}` : _secTxt(s.onS);
};
// ── Run session formats (B91) ─────────────────────────────────────────────────
// B90's weekly rotation for the four run key families (RVO2, RTHR, RTMP, RHIL; the long run keeps its own ladder). Each
// family has formats with their own ladders on the shared level scale; the classic format is RUN_LADDER (slot 0). Variants
// come from the same machinery as the bike (_fmtVariants: within ±15 % (±19 % where the grid has nothing closer) of the
// classic step's work above the family's floor and 14 min of its main set). Work and length are taken at a nominal
// threshold pace of 4:14 /km (RTNOM, the classic ladder's 250 m a minute at 106 %), so distance and time reps compare;
// two distance-based sessions compare the same at any pace. Hill efforts have no pace target: their work counts with an
// effort equivalent p (hill sprints 1.30, 45-90 s reps 1.12, 1-3 min reps 1.10, 3-5 min reps 1.06, as a fraction of
// threshold speed). A run variant is never near-identical to a variant of another format of its family within one ladder
// step (X in _fmtVariants), so the 12-week rule holds across formats too. Rotation: _fmtStep / _fmtWeek with the tables
// below (phase × run race kind _rfmtRaceKind × limiter _rfmtLimiter); bike and run families keep separate states.
const RUN_FMT_FAMS = ['RVO2', 'RTHR', 'RTMP', 'RHIL'];
const RFMT_NEAR_LV = 2;                                  // no near-identical variant of a run format within this many ladder steps
const RTNOM = 254.4;                                                    // nominal threshold pace, s/km
const _rOn = (m, p) => Math.round(m / 1000 * RTNOM / p);              // nominal seconds of a distance rep
const _rJogM = m => Math.min(180, Math.max(60, Math.round(m * 0.15 / 30) * 30));                 // 400 m: 1 min … 1200 m: 3 min
const _rJogT = s => s <= 90 ? s : Math.min(180, Math.max(90, Math.round(s * 0.75 / 30) * 30));   // 1 : 1 up to 90 s, then about 3 : 4
const _rS = (reps, onS, offS, p, lo, hi, x) => ({ reps, onS: Math.round(onS), offS: Math.round(offS), p, lo, hi, ...(x || {}) });
const _rD = (reps, m, offS, p, lo, hi, x) => _rS(reps, _rOn(m, p), offS, p, lo, hi, { m, ...(x || {}) });
const _rH = (reps, onS, offS, e, x) => _rS(reps, onS, offS, e, +(e - 0.02).toFixed(2), +(e + 0.02).toFixed(2), { hill: true, ...(x || {}) });
// VO2max targets by rep length: short reps (up to 75 s or 400 m) faster, long reps (over 150 s or 600 m) at 3k–5k pace
const _rvT = (s, m) => (m ? m <= 400 : s <= 75) ? [1.10, 1.07, 1.13] : (m ? m <= 600 : s <= 150) ? [1.08, 1.05, 1.11] : [1.06, 1.03, 1.09];
const _rSub = (reps, n, a, aP, b, bP, kind, off, x) => _rS(reps, n * (a + b), off, +((a * aP + b * bP) / (a + b)).toFixed(3),
  +(Math.min(aP, bP) - 0.02).toFixed(2), +(Math.max(aP, bP) + 0.02).toFixed(2), { sub: { n, aS: a, aP, bS: b, bP, kind }, ...(x || {}) });
// a pyramid or a descending set: one block per rep, jog half the rep after each (at least 1 min)
const _rPyr = (L, unit) => _PB(0, 'pyr', L.map(v => { const [p, lo, hi] = unit === 'm' ? _rvT(0, v) : _rvT(v * 60);
  const on = unit === 'm' ? _rOn(v, p) : v * 60; return { reps: 1, onS: on, offS: Math.max(60, Math.round(on / 2 / 15) * 15), p, lo, hi, ...(unit === 'm' ? { m: v } : {}) }; }), 0);
const _rDesc = (L, unit, rounds) => { const n = L.length;
  return _PB(0, 'vdesc', _flat(Array.from({ length: rounds }, () => L.map((v, i) => { const p = +(1.04 + 0.08 * i / (n - 1)).toFixed(2), on = unit === 'm' ? _rOn(v, p) : v * 60;
    return { reps: 1, onS: on, offS: Math.max(60, Math.round(on / 2 / 15) * 15), p, lo: +(p - 0.03).toFixed(2), hi: +(p + 0.03).toFixed(2), ...(unit === 'm' ? { m: v } : {}) }; }))), 0); };
const RFMT_GRID = {
  RVO2: {
    reps: () => _flat([800, 1000, 1200].map(m => _rg(3, 10).map(r => _rD(r, m, _rJogM(m), 1.06, 1.03, 1.10)))),
    '3030': () => _flat(_rg(2, 6).map(s => _rg(6, 16).map(n => _rS(s, 60 * n, 180, 1.10, 1.06, 1.14, { sub: { n, aS: 30, aP: 1.10, bS: 30, bP: 0.70, kind: '3030' } })))),
    '6060': () => _flat(_rg(1, 5).map(s => _rg(3, 10).map(n => _rS(s, 120 * n, 180, 1.08, 1.05, 1.11, { sub: { n, aS: 60, aP: 1.08, bS: 60, bP: 0.70, kind: '6060' } })))),
    short: () => [..._flat([400, 500, 600].map(m => _rg(6, 20).map(r => _rD(r, m, _rJogM(m), ..._rvT(0, m))))),
                  ..._flat([400, 500].map(m => _flat(_rg(2, 3).map(k => _rg(4, 8).map(n => _PB(0, 'sets', Array.from({ length: k }, () => _rD(n, m, _rJogM(m), ..._rvT(0, m))), 120))))))],
    time: () => _flat([120, 150, 180, 240].map(on => _rg(3, 10).map(r => _rS(r, on, _rJogT(on), ..._rvT(on))))),
    pyr: () => [...[[1, 2, 3, 2, 1], [1, 2, 3, 4, 3, 2, 1], [2, 3, 4, 3, 2], [1, 2, 3, 4, 5, 4, 3, 2, 1], [2, 3, 4, 5, 4, 3, 2], [1, 2, 1], [1, 2, 3, 2, 1, 2, 3, 2, 1], [2, 4, 6, 4, 2], [3, 4, 5, 4, 3],
                    [1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1]].map(L => _rPyr(L, 'min')),
                ...[[400, 800, 1200, 800, 400], [200, 400, 600, 800, 600, 400, 200], [400, 800, 1200, 1600, 1200, 800, 400], [600, 1000, 1400, 1000, 600],
                    [800, 1200, 1600, 1200, 800], [400, 600, 800, 1000, 800, 600, 400], [400, 800, 400], [200, 400, 800, 400, 200],
                    [1000, 1600, 2000, 1600, 1000], [400, 800, 1200, 1600, 2000, 1600, 1200, 800, 400]].map(L => _rPyr(L, 'm'))],
    // descending: every drop the same (5-4-3-2-1 min, 1200-1000-800-600-400 m), once or twice through
    vdesc: () => { const o = [];
      for (const L of [[5, 4, 3, 2, 1], [4, 3, 2, 1], [6, 4, 2], [6, 5, 4, 3], [5, 4, 3, 2], [4, 3, 2], [3, 2, 1], [8, 6, 4, 2], [6, 5, 4, 3, 2, 1]])
        for (const k of [1, 2]) if (k * L.reduce((a, b) => a + b, 0) <= 30) o.push(_rDesc(L, 'min', k));
      for (const L of [[1200, 1000, 800, 600, 400], [1600, 1200, 800, 400], [1000, 800, 600, 400], [2000, 1600, 1200, 800, 400], [1200, 1000, 800], [1000, 800, 600, 400, 200], [800, 600, 400, 200], [1600, 1400, 1200, 1000]])
        for (const k of [1, 2]) if (k * L.reduce((a, b) => a + b, 0) <= 6000) o.push(_rDesc(L, 'm', k));
      return o; },
    long: () => [..._flat([1600, 2000, 2400].map(m => _rg(1, 6).map(r => _rD(r, m, Math.max(180, Math.round(_rOn(m, 1.04) * 0.45 / 30) * 30), 1.04, 1.01, 1.07)))),
                 ..._flat([300, 360, 420, 480].map(on => _rg(1, 6).map(r => _rS(r, on, on >= 420 ? 210 : 180, 1.04, 1.01, 1.07))))],
    // long reps first, then short faster ones (like a hard middle part and a fast finish)
    mix: () => _flat([800, 1000, 1200, 1600].map(m1 => _flat(_rg(2, 5).map(r1 => _flat([200, 300, 400].map(m2 => _rg(4, 8).map(r2 =>
      _PB(0, 'mix', [_rD(r1, m1, _rJogM(m1), 1.06, 1.03, 1.09), _rD(r2, m2, _rJogM(m2), 1.10, 1.07, 1.13)], 120)))))))),
    // float reps: the recovery is a steady float, not a jog
    float: () => _flat([[60, 60], [90, 60], [120, 60], [120, 90], [180, 90], [150, 90]].map(([a, b]) => _flat(_rg(1, 2).map(r => _rg(3, 14)
      .filter(n => n * (a + b) >= 600 && n * (a + b) <= 1800 && n * (a + b) % 60 === 0).map(n => _rSub(r, n, a, 1.05, b, 0.82, 'rflt', 180)))))),
  },
  RTHR: {
    cruise: () => _flat([6, 8, 10].map(on => _rg(2, 8).map(r => _rS(r, on * 60, on <= 6 ? 90 : 120, 0.99, 0.97, 1.01)))),
    km: () => _flat([1000, 1200, 1600, 2000, 2400, 3000].map(m => _rg(2, 10).map(r => _rD(r, m, m <= 1200 ? 60 : m <= 2000 ? 90 : 120, 0.99, 0.97, 1.01)))),
    // long threshold: one continuous block (15-40 min) or 2-3 long blocks broken by a 1-min jog
    cont: () => [..._rg(15, 40).map(on => _rS(1, on * 60, 0, 0.99, 0.97, 1.01)), ..._flat(_rg(10, 20).map(on => _rg(2, 4).map(r => _rS(r, on * 60, 60, 0.99, 0.97, 1.01))))],
    // descending threshold blocks: even drops, a little faster each block
    desc: () => _flat(_rg(8, 24).map(a => _flat(_rg(2, 6).map(d => [3, 4].map(n => Array.from({ length: n }, (_, i) => a - i * d)).filter(L => L[L.length - 1] >= 4)))))
      .map(L => _PB(0, 'tdesc', L.map((m, i) => { const p = +(0.97 + 0.05 * i / (L.length - 1)).toFixed(2); return { reps: 1, onS: m * 60, offS: 120, p, lo: +(p - 0.02).toFixed(2), hi: +(p + 0.02).toFixed(2) }; }), 0)),
    // threshold, then a few fast minutes on tired legs
    fin: () => _flat(_rg(1, 3).map(r => _flat([8, 10, 12, 15, 20].map(m => [[4, 60], [6, 60], [8, 60], [3, 120], [4, 120]].map(([k, f]) =>
      _PB(0, 'tfin', [_rS(r, m * 60, 120, 0.99, 0.97, 1.01), _rS(k, f, f, 1.08, 1.05, 1.11)], 0)))))),
    // over-unders around threshold (1-3 min parts) and threshold / marathon pace in turns (3-8 min parts)
    ou: () => _flat([[60, 60], [90, 90], [120, 60], [120, 120], [180, 60], [180, 120]].map(([a, b]) => _flat(_rg(1, 3).map(r => _rg(2, 20)
      .filter(n => n * (a + b) >= 600 && n * (a + b) <= 2100 && n * (a + b) % 60 === 0).map(n => _rSub(r, n, a, 1.03, b, 0.93, 'rou', 180)))))),
    alt: () => _flat([[240, 240], [300, 300], [300, 180], [360, 240], [480, 240], [180, 180], [240, 120], [360, 360]].map(([a, b]) => _flat(_rg(1, 3).map(r => _rg(2, 20)
      .filter(n => n * (a + b) >= 600 && n * (a + b) <= 2400 && n * (a + b) % 60 === 0).map(n => _rSub(r, n, a, 0.99, b, 0.90, 'ralt', 180)))))),
    // progression run: from just above marathon pace to threshold, the threshold part at most a third
    prog: () => _flat(_rg(1, 2).map(r => _flat(_rg(20, 50).map(on => _rg(5, 15).filter(f => f <= on / 3).map(f => _rSub(r, 1, (on - f) * 60, 0.90, f * 60, 0.99, 'rprog', 180)))))),
  },
  RTMP: {
    steady: () => _flat(_rg(15, 50).map(on => _rg(1, 3).filter(r => r === 1 || on <= 30).map(r => _rS(r, on * 60, r > 1 ? 180 : 0, 0.91, 0.88, 0.94)))),
    mp: () => _flat([[600, 300], [480, 240], [300, 300], [900, 300], [360, 240], [720, 240]].map(([a, b]) => _flat(_rg(1, 2).map(r => _rg(1, 10)
      .filter(n => n * (a + b) >= 900 && n * (a + b) <= 3000).map(n => _rSub(r, n, a, 0.88, b, 0.93, 'rmp', 180)))))),
    prog: () => _flat(_rg(1, 2).map(r => _flat(_rg(15, 50).map(on => [1 / 2, 2 / 3].map(q => _rSub(r, 1, Math.round(on * q) * 60, 0.88, (on - Math.round(on * q)) * 60, 0.94, 'rtprog', 180)))))),
    fart: () => _flat([4, 5, 6].map(cy => _flat([30, 45, 60].map(b => _flat(_rg(1, 2).map(r => _rg(2, 12).filter(n => n * cy >= 15 && n * cy <= 45)
      .map(n => _rSub(r, n, cy * 60 - b, 0.90, b, 1.05, 'rfart', 180)))))))),
    reps: () => _flat([5, 6, 8, 10, 12, 15].map(on => _rg(2, 8).map(r => _rS(r, on * 60, 60, 0.91, 0.88, 0.94)))),
    // tempo that finishes at threshold (the threshold part at most a third)
    tthr: () => _flat(_rg(1, 2).map(r => _flat(_rg(15, 40).map(on => _rg(3, 10).filter(f => f <= on / 3).map(f => _rSub(r, 1, (on - f) * 60, 0.90, f * 60, 0.98, 'rtthr', 180)))))),
    // tempo, then strides for leg speed
    // cut-down tempo: even drops, from just under tempo to the top of the range
    cut: () => _flat(_rg(10, 24).map(a => _flat(_rg(2, 6).map(d => [3, 4].map(n => Array.from({ length: n }, (_, i) => a - i * d)).filter(L => L[L.length - 1] >= 4)))))
      .map(L => _PB(0, 'cdesc', L.map((m, i) => { const p = +(0.88 + 0.06 * i / (L.length - 1)).toFixed(2); return { reps: 1, onS: m * 60, offS: 120, p, lo: +(p - 0.02).toFixed(2), hi: +(p + 0.02).toFixed(2) }; }), 0)),
    tstr: () => _flat(_rg(1, 2).map(r => _flat(_rg(15, 40).filter(on => r === 1 || on <= 25).map(on => [4, 6, 8].map(n =>
      _PB(0, 'tstr', [_rS(r, on * 60, r > 1 ? 180 : 0, 0.91, 0.88, 0.94), _rS(n, 20, 60, 1.15, 1.10, 1.20)], 120)))))),
  },
  RHIL: {
    reps: () => _flat([60, 90, 120, 180].map(on => _rg(4, 12).map(r => _rH(r, on, on + 60, 1.10)))),
    '6090': () => _flat([45, 60, 90].map(on => _rg(4, 20).map(r => _rH(r, on, { 45: 90, 60: 120, 90: 150 }[on], 1.12)))),
    long: () => _flat([180, 240, 300, 360].map(on => _rg(2, 10).map(r => _rH(r, on, on, 1.06)))),
    // a hill pyramid: up and back down the lengths of the same hill, jog down about one and a half times the climb
    hpyr: () => _flat([[60, 90, 120, 90, 60], [45, 60, 90, 120, 90, 60, 45], [60, 120, 180, 120, 60], [90, 120, 180, 120, 90], [60, 90, 60], [45, 90, 120, 90, 45],
                       [60, 120, 60], [90, 180, 90], [120, 180, 240, 180, 120], [45, 90, 45], [45, 60, 90, 60, 45]].map(L => [1, 2].map(k => ({ ..._PB(0, 'hpyr', _flat(Array.from({ length: k }, () => L.map(on =>
      _rH(1, on, Math.round(on * 1.5 / 30) * 30, on <= 90 ? 1.12 : on <= 180 ? 1.10 : 1.06)))), 0), rounds: k })))),
    // hill sprints first (10-15 s, walk down), then hill reps on the same hill
    spr: () => _flat(_rg(4, 12, 2).map(s => _flat([10, 15].map(sp => _flat(_rg(3, 12).map(r => [60, 90, 120, 180].map(on =>
      _PB(0, 'spr', [_rH(s, sp, 90, 1.30), _rH(r, on, on + 60, 1.10)], 120)))))))),
    // hill circuits: hard up, a steady loop over the top and back down, a minute easy at the bottom
    circ: () => _flat([60, 90, 120, 150].map(a => _flat([120, 180, 240].map(b => _rg(2, 12).map(r => ({ ..._rSub(r, 1, a, 1.10, b, 0.90, 'circ', 60), hill: true })))))),
  },
};
const RFMT_ORDER = { RVO2: ['reps', '3030', '6060', 'short', 'time', 'pyr', 'vdesc', 'long', 'mix', 'float'], RTHR: ['cruise', 'cont', 'km', 'ou', 'alt', 'prog', 'desc', 'fin'],
  RTMP: ['steady', 'mp', 'prog', 'fart', 'reps', 'tthr', 'tstr', 'cut'], RHIL: ['reps', '6090', 'long', 'spr', 'circ', 'hpyr'] };
const RFMT_CLASSIC = { RVO2: 'reps', RTHR: 'cruise', RTMP: 'steady', RHIL: 'reps' };
const RFMT_CAT = { RVO2: [['3030', '6060', 'short', 'float'], ['reps', 'time', 'pyr', 'vdesc', 'long', 'mix']], RTHR: [['ou', 'alt', 'prog', 'fin'], ['cruise', 'km', 'cont', 'desc']], RTMP: [],
  RHIL: [['spr', '6090'], ['long', 'circ', 'hpyr']] };
Object.assign(FMT_FLOOR, { RVO2: 1.0, RTHR: 0.90, RTMP: 0.85, RHIL: 1.0 });
Object.assign(FMT_K, { RVO2: 8, RTHR: 8, RTMP: 8, RHIL: 8 });
// Weights: phase (base: controlled, aerobic formats), run race kind (short: 5k / 10k; half; mara: marathon; trail) and limiter
const RFMT_PHASE = {
  general: { RVO2: { reps: 1, '3030': 1, '6060': 1, short: 1, time: 1, pyr: 1, vdesc: 0.9, long: 0.9, mix: 1, float: 1 }, RTHR: { cruise: 1, km: 1, cont: 1, ou: 1, alt: 1, prog: 1, desc: 1, fin: 0.9 },
             RTMP: { steady: 1, mp: 1, prog: 1, fart: 1, reps: 1, tthr: 1, tstr: 1, cut: 1 }, RHIL: { reps: 1, '6090': 1, long: 1, spr: 1, circ: 1, hpyr: 1 } },
  base: { RVO2: { reps: 0.8, '3030': 1.4, '6060': 1.3, short: 0.8, time: 1.2, pyr: 0.8, vdesc: 0.6, long: 0.6, mix: 0.6, float: 1.3 },
          RTHR: { cruise: 1.4, km: 1.2, cont: 1.1, ou: 0.7, alt: 0.9, prog: 1, desc: 0.7, fin: 0.5 }, RTMP: { steady: 1.4, mp: 0.8, prog: 1.1, fart: 0.8, reps: 1.2, tthr: 0.7, tstr: 1.3, cut: 0.8 },
          RHIL: { reps: 1.2, '6090': 0.9, long: 1, spr: 1.4, circ: 1.1, hpyr: 0.9 } },
};
const RFMT_RACE = {
  short: { RVO2: { reps: 1.4, '3030': 1.8, '6060': 1.6, short: 2.4, time: 1.1, pyr: 1.6, vdesc: 1.4, long: 0.5, mix: 2, float: 1 },
           RTHR: { cruise: 1.2, km: 1.6, cont: 0.5, ou: 2.2, alt: 0.4, prog: 0.4, desc: 0.8, fin: 2.4 }, RTMP: { steady: 0.6, mp: 0.4, prog: 1, fart: 2.4, reps: 1.6, tthr: 1, tstr: 2.2, cut: 1.2 },
           RHIL: { reps: 1.4, '6090': 2.4, long: 0.5, spr: 2.2, circ: 0.9, hpyr: 1.4 } },
  half: { RVO2: { reps: 1.2, '3030': 0.7, '6060': 0.9, short: 0.6, time: 1.3, pyr: 1.1, vdesc: 1.2, long: 1.6, mix: 0.9, float: 1.5 },
          RTHR: { cruise: 1.6, km: 1.6, cont: 1.8, ou: 1.2, alt: 1.6, prog: 1.6, desc: 1.4, fin: 0.8 }, RTMP: { steady: 1.6, mp: 1.6, prog: 1.6, fart: 0.8, reps: 1.1, tthr: 1.6, tstr: 0.7, cut: 1.4 },
          RHIL: { reps: 1, '6090': 0.7, long: 1.8, spr: 0.6, circ: 1.4, hpyr: 1 } },
  mara: { RVO2: { reps: 1.1, '3030': 0.4, '6060': 0.6, short: 0.3, time: 1.4, pyr: 0.9, vdesc: 1.4, long: 2.2, mix: 0.5, float: 2 },
          RTHR: { cruise: 1.3, km: 1.1, cont: 2.2, ou: 0.8, alt: 2.6, prog: 2.6, desc: 1.6, fin: 0.4 }, RTMP: { steady: 2, mp: 2.8, prog: 2.2, fart: 0.4, reps: 0.8, tthr: 2, tstr: 0.4, cut: 1.2 },
          RHIL: { reps: 0.9, '6090': 0.4, long: 2.2, spr: 0.4, circ: 1.8, hpyr: 0.8 } },
  trail: { RVO2: { reps: 0.6, '3030': 0.8, '6060': 1, short: 0.5, time: 1.8, pyr: 1.2, vdesc: 1.2, long: 1.2, mix: 0.8, float: 1.6 },
           RTHR: { cruise: 1, km: 0.5, cont: 1.6, ou: 1.2, alt: 1.4, prog: 1.8, desc: 1.2, fin: 1 }, RTMP: { steady: 1.4, mp: 0.8, prog: 1.6, fart: 1.6, reps: 1, tthr: 1.4, tstr: 0.6, cut: 1 },
           RHIL: { reps: 1.2, '6090': 1, long: 2.6, spr: 0.8, circ: 2.6, hpyr: 1.8 } },
};
const RFMT_LIM = {
  rspd: { RVO2: { reps: 1.2, '3030': 1.6, '6060': 1.5, short: 2, pyr: 1.4, mix: 1.6, long: 0.5, float: 0.6, time: 0.8, vdesc: 0.8 },
          RTHR: { ou: 1.5, km: 1.4, fin: 1.6, cont: 0.6, alt: 0.6, prog: 0.6 }, RTMP: { fart: 1.6, tstr: 1.6, reps: 1.2, mp: 0.7 }, RHIL: { spr: 1.6, '6090': 1.5, long: 0.6, circ: 0.8 } },
  rend: { RVO2: { long: 2, float: 1.8, vdesc: 1.5, time: 1.5, short: 0.5, '3030': 0.6, '6060': 0.7, mix: 0.7 }, RTHR: { cont: 1.8, prog: 1.6, desc: 1.4, alt: 1.6, ou: 0.7, fin: 0.6, km: 0.8 },
          RTMP: { steady: 1.4, mp: 1.6, prog: 1.4, tthr: 1.4, cut: 1.2, fart: 0.6, tstr: 0.6 }, RHIL: { long: 1.6, circ: 1.5, spr: 0.6, '6090': 0.7 } },
  dur: {},
};
Object.assign(FMT_WHY, { short: 'your race is short and fast', half: 'your race is a half marathon', mara: 'your race is a marathon', trail: 'your race is a trail run with climbs',
  rspd: 'your longer races are strong for your 5k pace, so speed is the limiter', rend: 'you slow more than usual over longer races, so endurance is the limiter' });
// Run race kind of an event: short (5k, 10k, duathlon) | half | mara | trail (trail runs and hilly road runs), or null (bike races)
function _rfmtRaceKind(e) {
  if (!e) return null;
  const s = e.sport, km = e.km || (e.raceDistance && RUN_KM[e.raceDistance]) || null;
  if (s === 'trail' || (s === 'run' && km && e.elev != null && e.elev / km >= 25)) return 'trail';
  if (s === 'duathlon') return 'short';
  if (s === 'triathlon') return e.hours >= 8 ? 'mara' : 'half';
  if (s !== 'run') return null;
  if (km ? km <= 12 : e.hours < 1) return 'short';
  return (km ? km <= 30 : e.hours < 2.2) ? 'half' : 'mara';
}
// The run limiter: your own Riegel exponent from the best efforts of the last 180 days (the shortest and the longest
// distance, at least twice as long): typical 1.06; 1.03 or less = your longer races are strong for your speed (speed is the
// limiter: rspd), 1.10 or more = you slow more than usual over distance (endurance is the limiter: rend). Without two
// such distances there is no run limiter (phase and race kind only).
function _rfmtLimiter(c, today) {
  const B = {};
  (c.runBest || []).filter(r => Array.isArray(r) && RUN_KM[r[1]] && r[2] > 0 && r[0] >= _addDays(today, -180) && r[0] <= today)
    .forEach(r => { if (!B[r[1]] || r[2] < B[r[1]]) B[r[1]] = r[2]; });
  const D = Object.keys(B).sort((a, b) => RUN_KM[a] - RUN_KM[b]);
  if (D.length < 2 || RUN_KM[D[D.length - 1]] < 2 * RUN_KM[D[0]]) return { key: null, dur: false, e: null };
  const a = D[0], b = D[D.length - 1], e = +(Math.log(B[b] / B[a]) / Math.log(RUN_KM[b] / RUN_KM[a])).toFixed(3);
  return { key: e <= 1.03 ? 'rspd' : e >= 1.10 ? 'rend' : null, dur: false, e };
}
// the variants: formats in order (classic first), each kept apart from the formats before it
const RUN_VAR = _lazy(RUN_FMT_FAMS, fam => { const X = []; return Object.fromEntries(RFMT_ORDER[fam].map(f => [f, _fmtVariants(fam, f, X)])); });
const RUN_FMT = _lazy(RUN_FMT_FAMS, fam => Object.fromEntries(RFMT_ORDER[fam].map(f => [f, RUN_VAR[fam][f].map(v => v[0])])));
const RUN_SLOTS = _lazy(RUN_FMT_FAMS, fam => Object.fromEntries(RFMT_ORDER[fam].map(f => [f, Math.min(...RUN_VAR[fam][f].map(v => v.length))])));
const RFMT_LABEL = { RVO2: { reps: 'Track reps', '3030': '30/30s', '6060': '60/60s', short: 'Short reps', time: 'Timed reps', pyr: 'Pyramid', vdesc: 'Descending reps', long: 'Long reps',
                             mix: 'Mixed set', float: 'Float reps' },
  RTHR: { cruise: 'Cruise intervals', km: 'Distance reps', cont: 'Long blocks', ou: 'Over-unders', alt: 'Marathon-pace changes', prog: 'Progression', desc: 'Descending blocks', fin: 'Fast finish' },
  RTMP: { steady: 'Steady', mp: 'Marathon-pace blocks', prog: 'Progression', fart: 'Pickups', reps: 'Tempo reps', tthr: 'Threshold finish', tstr: 'Tempo and strides', cut: 'Cut-downs' },
  RHIL: { reps: 'Hill reps', '6090': 'Short hill reps', long: 'Long hill reps', spr: 'Sprints', circ: 'Circuits', hpyr: 'Hill pyramid' } };
// names by format (cont: one block or broken; ou: over-unders or threshold / marathon pace)
const RFMT_NAME = { RVO2: { reps: 'VO2max repeats', '3030': '30/30 run intervals', '6060': '60/60 run intervals', short: 'Short VO2max repeats', time: 'Timed VO2max repeats',
                            pyr: 'Run pyramid', vdesc: 'Descending VO2max repeats', long: 'Long VO2max repeats', mix: 'Mixed VO2max repeats', float: 'VO2max float reps' },
  RTHR: { cruise: 'Cruise intervals', km: 'Threshold repeats', cont: 'Continuous threshold run', broken: 'Broken threshold run', ou: 'Run over-unders', alt: 'Threshold and marathon pace',
          prog: 'Progression run to threshold', desc: 'Descending threshold run', fin: 'Threshold with a fast finish' },
  RTMP: { steady: 'Tempo run', mp: 'Tempo with marathon-pace blocks', prog: 'Progression tempo run', fart: 'Tempo with pickups', reps: 'Tempo repeats',
          tthr: 'Tempo with a threshold finish', tstr: 'Tempo run and strides', cut: 'Cut-down tempo run' },
  RHIL: { reps: 'Hill repeats', '6090': 'Short hill repeats', long: 'Long hill repeats', spr: 'Hill sprints and repeats', circ: 'Hill circuits', hpyr: 'Hill pyramid' } };
const RFMT_IF = { RVO2: { reps: 0.86, '3030': 0.84, '6060': 0.85, short: 0.86, time: 0.86, pyr: 0.86, vdesc: 0.87, long: 0.87, mix: 0.86, float: 0.86 },
  RTHR: { cruise: 0.88, km: 0.88, cont: 0.90, ou: 0.89, alt: 0.88, prog: 0.87, desc: 0.89, fin: 0.89 }, RTMP: { steady: 0.85, mp: 0.85, prog: 0.85, fart: 0.86, reps: 0.85, tthr: 0.86, tstr: 0.84, cut: 0.85 },
  RHIL: { reps: 0.83, '6090': 0.83, long: 0.84, spr: 0.80, circ: 0.84, hpyr: 0.83 } };
const RFMT_TAIL = {
  RVO2: { reps: 'Last rep as fast as the first; on a track or a flat loop.', '3030': 'Quick and relaxed, not a sprint: every set as even as the first.',
          '6060': 'One minute on, one minute off: the same pace on every rep, from the first to the last.', short: 'Short and fast with short jogs: quick, light steps, the last rep as fast as the first.',
          time: 'Timed reps work on any flat loop: the last rep as strong as the first.', pyr: 'Pace the long reps in the middle so the way down is as fast as the way up.',
          vdesc: 'Shorter reps, faster pace: start controlled, the last ones are the fastest.', long: 'Long reps at 5k to 10k effort: even pace, relaxed shoulders.',
          mix: 'The long reps first, then the short ones a little faster, like a hard middle part and a fast finish.',
          float: 'The floats are steady running, not a jog: they keep the effort going between the fast parts.' },
  RTHR: { cruise: 'Comfortably hard: you could hold it for about an hour. Even pace, relaxed shoulders.', km: 'Threshold by distance: even splits on every rep, short jogs between.',
          cont: 'One steady block at threshold: settle into the pace in the first minutes, then hold it.', broken: 'The short jogs keep it close to one long block: hold the pace, no rushed restarts.',
          ou: 'The faster parts build up fatigue; the steadier parts teach you to clear it while still running hard.', alt: 'Threshold and marathon pace in turns: change pace smoothly, no surges.',
          prog: 'Start at marathon pace and finish at threshold: the last part is the hardest, so start controlled.',
          desc: 'Shorter blocks, a little faster each time: finish the last one strongest.', fin: 'Threshold first, then a few fast minutes on tired legs, like the end of a race.' },
  RTMP: { steady: 'Steady and controlled (RPE 6), a pace you could race for about two hours.', mp: 'Marathon pace and tempo in turns: smooth changes, relaxed breathing.',
          prog: 'Start just under tempo and finish at the top of the range.', fart: 'Short pickups in a steady run: back to tempo straight after each.',
          reps: 'Tempo in reps with short jogs: even pace on every rep.', tthr: 'Tempo that finishes at threshold: the last minutes of each block are the hardest.',
          tstr: 'Strides after the tempo: quick and relaxed, not a sprint, with a full recovery between.',
          cut: 'Each block a little shorter and a little faster: finish the last one at the top of the range.' },
  RHIL: { reps: 'A 4–8 % hill: drive the arms, quick steps, tall posture. Strength for running with less impact than speed work.',
          '6090': 'A short, steep hill: drive the arms, quick steps, walk down if you need to.', long: 'A long, steady hill: strong and even, like a climb in a race. Jog down easy.',
          spr: 'Sprints first while you are fresh: full effort but short, walk down for a full recovery. Then the reps on the same hill.',
          circ: 'Hard up, steady over the top and round: strength and running on tired legs.',
          hpyr: 'Up and down the lengths of one hill: the same effort on every climb, the longest ones in the middle.' },
};
// a run step at the athlete's pace: distance reps take their time from the threshold pace (pyramid and descending jogs follow the rep)
function _rReal(k, T) {
  const one = b => { if (!(b.m && T)) return b; const onS = Math.round(b.m / 1000 * T / b.p);
    return { ...b, onS, ...(k.bk === 'pyr' || k.bk === 'vdesc' ? { offS: Math.max(60, Math.round(onS / 2 / 15) * 15) } : {}) }; };
  if (!k.blocks) return one(k);
  return { ...k, ..._PB(k.lv, k.bk, k.blocks.map(one), k.gapS || 0) };
}
// This week's run format of a family: the rotation at the week's ladder step (the run level as of Monday). The replay runs
// per ladder step, so after a level change it can land on last week's format: then the week takes its second pick (alt). The weeks are followed forward from `back` weeks ago, each at its own level
// (lv: levels by Monday, filled from the history as of that Monday).
function _rfmtWeek(c, acts, fam, mon, back, lv) {
  const H = [];
  let p = null;
  for (let w = _addDays(mon, -7 * back); w <= mon; w = _addDays(w, 7)) {
    const L = lv[w] || (lv[w] = _runProg(c, acts, w, c._load ? c._load.run.ctl : 0));
    const r = _fmtWeek(c, fam, w, _runIdx(fam, Math.max(1, L && L[fam] != null ? L[fam] : 2)));
    p = r.f === H[H.length - 1] && r.alt !== r.f ? { ...r, f: r.alt, k: r.k2, alt: r.f, k2: r.k, why: 'rot' } : r;
    H.push(p.f);
  }
  return p;
}
// the work part of a run key session for compliance: work seconds, its mean fraction of threshold speed, easy seconds
// (null for hill sessions: no pace to check)
function _rkMix(st) {
  if (!st || st.hill || (st.blocks && st.blocks.some(b => b.hill))) return null;
  const f = b => b.sub ? (b.sub.aP * b.sub.aS + b.sub.bP * b.sub.bS) / (b.sub.aS + b.sub.bS) : b.p;
  if (!st.blocks) return st.p == null && !st.sub ? null : { work: st.reps * st.onS, f: f(st), off: st.reps * st.offS };
  const work = st.blocks.reduce((a, b) => a + b.reps * b.onS, 0);
  return { work, f: st.blocks.reduce((a, b) => a + b.reps * b.onS * f(b), 0) / work,
           off: st.blocks.reduce((a, b) => a + b.reps * b.offS, 0) + (st.blocks.length - 1) * (st.gapS || 0) };
}
// Level per run family (the B76 framework): a start from run fitness (CTL) plus half a level per hard run of the last 56
// days that has no compliance record (older than the scoring window), then the scored runs in order: a completed key run
// moves the level up by the ladder's step (not when it was more than a level below yours), a partly done or too hard one
// holds it, a run without the work (too easy) or a missed key run costs half a level. The long run level comes from the
// longest run of those weeks; scored long runs only hold it or lower it (the longest run already counts the good ones).
function _runProg(c, acts, today, runCtl) {
  if (c._runLvPin) return { RVO2: 2, RTHR: 2, RTMP: 2, RHIL: 2, RLONG: 2, ...(typeof c._runLvPin === 'function' ? c._runLvPin(today) : c._runLvPin) };   // tests only: fixed run levels (or by date)
  const from = _addDays(today, -56), H = c._compHist || [], rec = new Set(H.filter(r => r.id != null && !r.swap).map(r => r.id));
  const runs = acts.filter(a => _isRun(a) && a.kind !== 'commute' && a.date >= from && a.date < today);
  const L = c._rt.lthr, hard = runs.filter(a => !rec.has(a.id) && a.hr && a.mt >= 1200 && a.hr >= 0.9 * L).length;
  const base = _progDefault(runCtl || 0), lv0 = Math.min(10, base + Math.min(3, hard * 0.5));
  const longest = runs.reduce((x, a) => Math.max(x, (a.mt || 0) / 60), 0);
  let ll = 1; RUN_LADDER.RLONG.forEach(s => { if (!s.late && s.dur <= longest + 10) ll = s.lv; });
  const P = { RVO2: lv0, RTHR: lv0, RTMP: lv0, RHIL: lv0, RLONG: Math.min(10, Math.max(ll, base)) };
  const clamp = v => Math.round(Math.min(10, Math.max(1, v)) * 20) / 20;
  const ev = H.filter(r => r.sport === 'run' && P[r.code === 'LONGR' ? 'RLONG' : r.code] != null && (r.id != null ? r.date : r.plannedDate) >= from && (r.id != null ? r.date : r.plannedDate) < today)
    .map(r => ({ r, d: r.id != null ? r.date : r.plannedDate, f: r.code === 'LONGR' ? 'RLONG' : r.code }))
    .filter(e => e.r.key || e.f === 'RLONG').sort((x, y) => x.d.localeCompare(y.d));
  for (const { r, f } of ev) {
    const lv = P[f];
    if (r.id == null || r.status === 'tooeasy' || r.status === 'missed') P[f] = clamp(lv - 0.5);
    else if (r.status === 'completed' && f !== 'RLONG' && !(r.lv != null && r.lv < lv - 1)) P[f] = clamp(lv + _progInc(lv));
  }
  return P;
}
function _runSess(c, code, fEnd = 1, fLong = 1, short = false) {
  const mm = code.match(/^(ENDR|LONGR|RECR|END|LONG)(\d+)$/), raw = mm ? mm[1] : code, n0 = mm ? +mm[2] : 0;
  const bikeCode = !_isRunCode(code);
  const base = bikeCode ? RUN_OF[raw] : raw;
  const n = bikeCode && n0 ? Math.round(n0 * 0.6 / 5) * 5 : n0;      // a bike slot's minutes as run minutes
  const RT = c._rt || { pace: null, lthr: _lthr(c) + 5 }, T = RT.pace, L = RT.lthr;
  const b = x => Math.round(L * x), hb = (lo, hi) => `${b(lo)}–${b(hi)} bpm`;
  const pr = (lo, hi) => T ? `${_paceTxt(T / hi)}–${_paceTxt(T / lo)} /km` : null;
  const tgt = (lo, hi, hlo, hhi) => ({ pace: T && lo ? { lo: Math.round(T / hi), hi: Math.round(T / lo) } : null, hr: hlo || hhi ? { lo: hlo ? b(hlo) : null, hi: hhi ? b(hhi) : null } : null });
  const LVW = c._lvlRunW || c._lvlRun;                     // B91: the plan's levels as of Monday (c._lvlRunW), else today's
  const lvOf = fam => Math.max(1, LVW && LVW[fam] != null ? LVW[fam] : 2);
  // B91 session formats: this week's format per family (c._rfmt, set by _coachPlan; classic without it), its variant
  // (the format's count mod the variants at the level used; tests and previews may name one: c._rfmtVar); the short
  // version is the step below in the same slot
  const fmtOf = fam => { const O = RFMT_ORDER[fam]; return O && c._rfmt && O.includes(c._rfmt[fam]) ? c._rfmt[fam] : RFMT_CLASSIC[fam]; };
  const ks = fam => {
    if (!RFMT_ORDER[fam]) { const i = Math.max(0, _runIdx(fam, lvOf(fam)) - (short ? 1 : 0)); return { ...RUN_LADDER[fam][i], wu: short ? 10 : 15, cd: short ? 5 : 10 }; }
    const fm = fmtOf(fam), kk = Math.max(0, (c._rfmtK && c._rfmtK[fam]) || 0), vs = c._rfmtVar && c._rfmtVar[fam] != null ? c._rfmtVar[fam] : null;
    const i = Math.max(0, _runIdx(fam, lvOf(fam)) - (short ? 1 : 0)), V = RUN_VAR[fam][fm][i], vi = vs != null ? Math.min(vs, V.length - 1) : kk % V.length;
    return { ..._rReal(V[vi], T), fmt: fm, vi, wu: short ? 10 : 15, cd: short ? 5 : 10 };
  };
  const kdur = k => Math.round(k.wu + _kMainS(k) / 60 + k.cd);
  const tm = _secTxt;
  // a target in words: pace with a threshold pace; else heart rate or feel by intensity (fast parts of 90 s or less by feel)
  const atx = (p, lo, hi, sec) => T ? `at ${pr(lo, hi)}` : p >= 1.02 ? (sec <= 90 ? 'fast (RPE 8–9)' : `at ${b(1.0)}+ bpm by the end of each rep (RPE 8–9)`)
    : p >= 0.96 ? `at ${hb(0.95, 1.00)} (RPE 7)` : p >= 0.895 ? `at ${hb(0.90, 0.94)} (RPE 6)` : p >= 0.85 ? `at ${hb(0.86, 0.90)} (RPE 5)` : `at ${hb(0.80, 0.86)} (RPE 4)`;
  const part = p => T ? `at ${pr(p - 0.02, p + 0.02)}` : p >= 1.02 ? '(RPE 8)' : atx(p);       // a part inside a rep
  const at = k => k.hill ? 'hard uphill (RPE 8)' : atx(k.p, k.lo, k.hi, k.onS);
  const len = k => k.m ? `${k.m} m` : tm(k.onS);
  const rp = k => k.reps > 1 ? `${k.reps} × ` : '';
  const jg = k => k.reps > 1 && k.offS ? ` with ${tm(k.offS)} jog` : '';
  const reps = k => k.reps === 1 ? `${tm(k.onS)} continuous ${at(k)}` : `${k.reps} × ${len(k)} ${at(k)} with ${tm(k.offS)} jog`;
  const lst = (B, sec) => B.some(x => x.m) ? `${B.map(x => x.m).join('-')} m` : sec ? `${B.map(x => x.onS).join('-')} s` : `${B.map(x => x.onS / 60).join('-')} min`;
  const what = k => {
    const u = k.sub, B = k.blocks;
    if (B) {
      const A = B[0], Z = B[B.length - 1];
      if (k.bk === 'sets') return `${B.length} sets of ${A.reps} × ${A.m} m ${at(A)} with ${tm(A.offS)} jog, ${tm(A.offS + k.gapS)} jog between sets`;
      if (k.bk === 'pyr') { const sh = B.reduce((a, x) => x.onS < a.onS ? x : a), lg = B.reduce((a, x) => x.onS > a.onS ? x : a);
        const tg = T ? (sh.p === lg.p ? `at ${pr(lg.lo, lg.hi)}` : `from ${pr(lg.lo, lg.hi)} on the longest reps to ${pr(sh.lo, sh.hi)} on the shortest`) : 'hard (RPE 8–9) with the short reps fastest';
        return `a pyramid of ${lst(B)} ${tg}, jog half the rep time after each (at least 1 min)`; }
      if (k.bk === 'vdesc' || k.bk === 'tdesc' || k.bk === 'cdesc') { const n = B.findIndex((x, j) => j > 0 && x.onS > B[j - 1].onS), m = n > 0 ? n : B.length, x = B.slice(0, m);
        const tg = T ? `from ${pr(x[0].lo, x[0].hi)} to ${pr(x[m - 1].lo, x[m - 1].hi)}` : k.bk === 'tdesc' ? `from ${hb(0.93, 0.97)} (RPE 6–7) to ${hb(0.97, 1.01)} (RPE 7–8)`
          : k.bk === 'cdesc' ? `from ${hb(0.88, 0.92)} (RPE 5) to ${hb(0.92, 0.96)} (RPE 6–7)` : 'from hard (RPE 8) to very hard (RPE 9)';
        return `${B.length > m ? `${B.length / m} × ` : ''}${lst(x)} getting faster ${tg}, ${k.bk === 'vdesc' ? 'jog half the rep time after each (at least 1 min)' : `${tm(A.offS)} jog after each`}`; }
      if (k.bk === 'mix' || k.bk === 'tfin') return `${reps(A)}, ${k.gapS ? `${tm(k.gapS)} more jog, ` : ''}then ${Z.reps} × ${len(Z)} ${at(Z)} with ${tm(Z.offS)} jog`;
      if (k.bk === 'tstr') return `${reps(A)}, ${tm(k.gapS)} more jog, then ${Z.reps} × ${Z.onS} s strides (quick and relaxed) with ${tm(Z.offS)} walk or jog`;
      if (k.bk === 'spr') return `${A.reps} × ${A.onS} s hill sprints (RPE 9) with a walk back down (${tm(A.offS)}), ${tm(k.gapS)} more jog, then ${Z.reps} × ${tm(Z.onS)} hard uphill (RPE 8) with a jog back down (${tm(Z.offS)})`;
      const r = k.rounds || 1;
      return `${lst(B.slice(0, B.length / r), true)} hard uphill (RPE 8) as a pyramid${r > 1 ? ' twice through' : ''}, jog back down after each (about one and a half times the climb)`;   // hpyr
    }
    if (u) {
      if (u.kind === '3030' || u.kind === '6060') return `${k.reps > 1 ? `${k.reps} sets of ` : ''}${u.n} × (${tm(u.aS)} fast, ${tm(u.bS)} jog)${T ? ` (fast = ${pr(k.lo, k.hi)})` : ''}` +
        `${k.reps > 1 ? ` with ${tm(k.offS)} jog between sets` : ''}`;
      if (u.kind === 'rou') return `${rp(k)}${tm(k.onS)} over-unders of ${u.n} × (${tm(u.aS)} ${part(u.aP)} then ${tm(u.bS)} ${part(u.bP)})${jg(k)}`;
      if (u.kind === 'ralt' || u.kind === 'rmp') return `${rp(k)}${tm(k.onS)} alternating ${tm(u.aS)} ${part(u.aP)} and ${tm(u.bS)} ${part(u.bP)}${jg(k)}`;
      if (u.kind === 'rflt') return `${rp(k)}${u.n} × (${tm(u.aS)} ${part(u.aP)} then ${tm(u.bS)} float ${part(u.bP)})${k.reps > 1 ? ` with ${tm(k.offS)} jog between sets` : ''}`;
      if (u.kind === 'rfart') return `${rp(k)}${tm(k.onS)} ${part(u.aP)} with a ${u.bS} s pickup ${part(u.bP)} every ${tm(u.aS + u.bS)}${jg(k)}`;
      if (u.kind === 'circ') return `${k.reps} hill circuits of ${tm(u.aS)} hard uphill (RPE 8) then ${tm(u.bS)} steady ${part(u.bP)} on the way round, ${tm(k.offS)} easy at the bottom after each`;
      return `${rp(k)}${tm(k.onS)} building up (${tm(u.aS)} ${part(u.aP)} then ${tm(u.bS)} ${part(u.bP)})${jg(k)}`;          // rprog, rtprog, rtthr
    }
    if (k.fmt === '6090') return `${k.reps} × ${tm(k.onS)} hard uphill (RPE 8–9) on a short steep hill, walk or jog back down (${tm(k.offS)})`;
    if (k.hill && k.fmt === 'long') return `${k.reps} × ${tm(k.onS)} strong uphill (RPE 7–8) on a long steady hill, jog back down (${tm(k.offS)})`;
    if (k.hill) return `${k.reps} × ${tm(k.onS)} ${at(k)} on a steady hill, jog back down (${tm(k.offS)})`;
    if (k.fmt === 'cont' && k.reps > 1) return `${k.reps} × ${tm(k.onS)} ${at(k)} with only ${tm(k.offS)} jog between`;
    return reps(k);
  };
  const kdesc = (k, tail) => `${k.wu} min easy jog with 4 strides, ${what(k)}, ${k.cd} min easy jog.${tail ? ' ' + tail : ''}`;
  const blk = x => ({ reps: x.reps, onS: x.onS, offS: x.offS, p: x.p, lo: x.lo, hi: x.hi, ...(x.m ? { m: x.m } : {}), ...(x.hill ? { hill: true } : {}), ...(x.sub ? { sub: { ...x.sub } } : {}) });
  const kst = k => ({ wu: k.wu, ...blk(k), on: Math.max(1, Math.round(k.onS / 60)), off: Math.round(k.offS / 60), cd: k.cd,
                      ...(k.blocks ? { blocks: k.blocks.map(blk), gapS: k.gapS || 0, bk: k.bk } : {}), ...(k.fmt ? { fmt: k.fmt } : {}), tp: T || null, lthr: L, sport: 'run' });
  // name and why tail per format (long threshold: one block or broken)
  const vr = k => k.fmt === 'cont' && k.reps > 1 ? 'broken' : k.fmt;
  const fName = (fam, k) => fam === 'RVO2' && k.fmt === 'reps' && k.sub ? '30/30 run intervals' : RFMT_NAME[fam][vr(k)];
  const fTail = (fam, k) => RFMT_TAIL[fam][vr(k)] || RFMT_TAIL[fam][k.fmt];
  const ssV = k => !!(k.sub && ['3030', '6060'].includes(k.sub.kind)) && k.fmt !== 'reps';
  const K = fam => ks(fam);
  const lib = {
    RECR: () => ({ name: 'Recovery run', zone: 'Z1', zi: 0, dur: Math.max(20, Math.min(35, n || 30)), ifv: 0.65,
                   pace: T ? `≥ ${_paceTxt(T / 0.78)} /km` : null, hr: `< ${b(0.85)} bpm`, targets: tgt(0.70, 0.78, null, 0.85),
                   desc: 'Very easy jog (RPE 1–2), walk breaks are fine. Optional: skip it if your legs are sore.' }),
    ENDR: () => ({ name: 'Easy run', zone: 'Z2', zi: 1, dur: Math.min(75, Math.max(25, Math.round((n || 40) * fEnd / 5) * 5)), ifv: 0.74,
                   pace: pr(0.78, 0.88), hr: hb(0.85, 0.89), targets: tgt(0.78, 0.88, 0.85, 0.89),
                   desc: `Easy, conversational pace (RPE 3–4). Keep heart rate below ${b(0.89)} bpm; slow down on hills instead of pushing.` }),
    OPENR: () => ({ name: 'Easy run + strides', zone: 'Z2 · Z6', zi: 1, dur: 40, ifv: 0.74, pace: pr(0.78, 0.88), hr: hb(0.85, 0.89), targets: tgt(0.78, 0.88, 0.85, 0.89),
                    desc: '30–35 min easy, then 6 × 20 s strides (quick and relaxed, not a sprint) with 60 s walk or jog between. Good form, quick feet.' }),
    PRER: () => ({ name: 'Pre-race shakeout', zone: 'Z2 · Z5', zi: 1, dur: 25, ifv: 0.72, pace: pr(0.78, 0.88), hr: hb(0.85, 0.89), targets: tgt(0.78, 0.88, 0.85, 0.89),
                   desc: '15–20 min very easy with 4 × 20 s strides at race pace, 60 s jog between. Legs should feel light, not tired.' }),
    LONGR: () => {
      const dur = Math.min(150, Math.max(45, Math.round(RUN_LADDER.RLONG[_runIdx('RLONG', lvOf('RLONG'))].dur * fLong / 5) * 5));
      const st = RUN_LADDER.RLONG[_runIdx('RLONG', lvOf('RLONG'), dur + 10)];
      const o = { name: 'Long run', zone: 'Z2', zi: 1, dur, ifv: 0.75, pace: pr(0.78, 0.88), hr: hb(0.85, 0.89), targets: tgt(0.78, 0.88, 0.85, 0.89),
                  level: st.lv, levelText: `Long run level ${_progLvTxt(st.lv)}`,
                  desc: `Steady and easy (RPE 3–4), heart rate below ${b(0.89)} bpm. Take water; beyond 90 min, 30–60 g carbs per hour.` };
      if (st.late && !c._noLateRun) {
        o.late = { reps: 1, on: st.late.min, off: 0, p: st.late.p, lo: st.late.lo, hi: st.late.hi, kind: st.late.kind };
        const rng = T ? pr(st.late.lo, st.late.hi) : hb(0.90, 0.94);
        o.desc += st.late.kind === 'fast' ? ` Fast finish: the last ${st.late.min} min at ${rng}.` : ` Progression: build over the last ${st.late.min} min up to ${rng}.`;
        o.name = st.late.kind === 'fast' ? 'Long run, fast finish' : 'Progression long run';
      }
      return o;
    },
    RVO2: () => { const k = K('RVO2'); return { name: fName('RVO2', k), zone: 'Z5', zi: 4, dur: kdur(k), ifv: RFMT_IF.RVO2[k.fmt],
      pace: pr(k.lo, k.hi), hr: ssV(k) ? 'by feel: it lags on short efforts' : `> ${L} bpm late in each rep`, targets: tgt(k.lo, k.hi, 1.0, null), struct: kst(k), lv: k.lv, k,
      desc: kdesc(k, fTail('RVO2', k)) }; },
    RTHR: () => { const k = K('RTHR'); return { name: fName('RTHR', k), zone: 'Z4', zi: 3, dur: kdur(k), ifv: RFMT_IF.RTHR[k.fmt],
      pace: pr(k.lo, k.hi), hr: hb(0.95, 1.00), targets: tgt(k.lo, k.hi, 0.95, 1.00), struct: kst(k), lv: k.lv, k,
      desc: kdesc(k, fTail('RTHR', k)) }; },
    RTMP: () => { const k = K('RTMP'); return { name: fName('RTMP', k), zone: 'Z3', zi: 2, dur: kdur(k), ifv: RFMT_IF.RTMP[k.fmt],
      pace: pr(k.lo, k.hi), hr: hb(0.90, 0.94), targets: tgt(k.lo, k.hi, 0.90, 0.94), struct: kst(k), lv: k.lv, k,
      desc: kdesc(k, fTail('RTMP', k)) }; },
    RHIL: () => { const k = K('RHIL'); return { name: fName('RHIL', k), zone: 'Z5', zi: 4, dur: kdur(k), ifv: RFMT_IF.RHIL[k.fmt],
      pace: null, hr: 'by feel (RPE 8)', targets: tgt(null, null, null, null), struct: kst(k), lv: k.lv, k,
      desc: kdesc(k, fTail('RHIL', k)) }; },
  };
  const s0 = lib[base]();
  const s = { ...s0, code: base, base, sport: 'run', key: RUN_KEYC.includes(base) };
  delete s.lv; delete s.k;
  if (s.key) { s.level = s0.lv; s.levelText = `${RUN_FAM_NAME[base]} level ${_progLvTxt(s0.lv)}`; if (short) { s.short = true; s.name += ' (short)'; } }
  // B91 session format: id, short label, why this week has it (inside the plan), the variant
  if (s.key && s0.k && s0.k.fmt) {
    const lb = RFMT_LABEL[base][s0.k.fmt], w = c._rfmtWhy && c._rfmtWhy[base];
    s.format = { id: s0.k.fmt, label: lb, why: w ? `${lb}: ${FMT_WHY[w]}.` : null, variant: s0.k.vi };
  }
  if (s.levelText) s.desc += ` ${s.levelText}.`;
  s.tss = Math.round(s.dur / 60 * s.ifv * s.ifv * 100);
  return s;
}
// After the week is placed (running and both mode): at most `maxDays` run days (the shortest easy runs go first), run
// minutes at most 10 % above the average of the last 4 weeks (at least 90 min; easy runs shrink first, then the long
// run), and the long run at most 30 % of the week's run minutes. Returns the notes for the week.
function _runWeekGuard(c, fin, firstPlan, done, maxDays, capMin) {
  const notes = [], isR = s => s && s.sport === 'run' && s.dur > 0, doneRunMin = done.min, doneDays = done.days;
  const tss = s => Math.round(s.dur / 60 * s.ifv * s.ifv * 100);
  const idx = () => fin.map((s, i) => i >= firstPlan && isR(s) ? i : -1).filter(i => i >= 0);
  let drop = idx().filter(i => ['ENDR', 'RECR'].includes(fin[i].base)).sort((a, b) => fin[a].dur - fin[b].dur || b - a);
  let dropped = 0;
  while (idx().length + doneDays > maxDays && drop.length) { const i = drop.shift(); fin[i] = { ..._sess(c, 'REST'), runDrop: true }; dropped++; }
  if (dropped) notes.push(`At most ${maxDays} run days a week at your current running fitness: ${dropped === 1 ? 'one easy run becomes a rest day' : `${dropped} easy runs become rest days`} (cycling or swimming instead is fine).`);
  const cap = capMin;
  const total = () => doneRunMin + idx().reduce((x, i) => x + fin[i].dur, 0);
  let cut = false;
  for (const base of ['ENDR', 'RECR', 'KEY', 'LONGR', 'OPENR']) {
    if (base === 'KEY') {                    // then the key runs in their short version (same pace, fewer reps)
      for (const i of idx().filter(j => fin[j].key && !fin[j].short)) {
        if (total() <= cap) break;
        const sh = _sess(c, fin[i].base, 1, 1, true);
        if (sh.dur < fin[i].dur) { fin[i] = { ...sh, workouts: fin[i].workouts }; cut = true; }
      }
      continue;
    }
    for (const i of idx().filter(j => fin[j].base === base).sort((a, b) => fin[b].dur - fin[a].dur)) {
      const over = total() - cap; if (over <= 0) break;
      const min = base === 'LONGR' ? 45 : base === 'RECR' ? 20 : 25, d = Math.max(min, Math.floor((fin[i].dur - over) / 5) * 5);
      if (d < fin[i].dur) { fin[i] = { ...fin[i], dur: d, tss: tss({ ...fin[i], dur: d }) }; cut = true; }
    }
  }
  // still over at the shortest lengths: the shortest easy runs become rest days
  for (const i of idx().filter(j => ['ENDR', 'RECR'].includes(fin[j].base)).sort((a, b) => fin[a].dur - fin[b].dur)) {
    if (total() <= cap) break;
    fin[i] = { ..._sess(c, 'REST'), runDrop: true }; cut = true;
  }
  if (cut) notes.push(`Run volume held at about ${_durTxt(cap)} this week: at most 10 % more than your recent weeks, so bones and tendons keep up.`);
  const li = idx().find(i => fin[i].base === 'LONGR');
  if (li !== undefined) {
    const others = total() - fin[li].dur, mx = Math.max(45, Math.floor(others * 0.3 / 0.7 / 5) * 5);
    if (fin[li].dur > mx) {
      fin[li] = { ...fin[li], dur: mx, tss: tss({ ...fin[li], dur: mx }) };
      if (fin[li].late) { const { late, ...r } = fin[li]; fin[li] = r; }
      notes.push(`Long run cut to ${_durTxt(mx)}: at most 30 % of the week's running.`);
    }
  }
  return notes;
}
// running mode: the planner's shared notes speak of runs, not rides
const _RUN_WORDS = [[/\bLong endurance ride\b/g, 'Long run'], [/\blong endurance ride\b/g, 'long run'], [/\bLong ride\b/g, 'Long run'], [/\blong ride\b/g, 'long run'],
  [/\bEasy spin\b/g, 'Easy jog'], [/\beasy spin\b/g, 'easy jog'], [/\bspin\b/g, 'jog'], [/\briding\b/g, 'running'], [/\bRide\b/g, 'Run'], [/\bride\b/g, 'run'],
  [/\brides\b/g, 'runs'], [/\bridden\b/g, 'run']];
const _runWords = t => _RUN_WORDS.reduce((s, [re, to]) => s.replace(re, to), t);
// Bricks (both mode): in build and peak weeks before a triathlon or duathlon, the long ride ends with a short easy run.
function _brick(c, s, ev) {
  const RT = c._rt, min = ev.sport === 'duathlon' ? 10 : ev.hours >= 4 ? 20 : 15;
  const rng = RT.pace ? `${_paceTxt(RT.pace / 0.88)}–${_paceTxt(RT.pace / 0.78)} /km` : `below ${Math.round(RT.lthr * 0.89)} bpm`;
  return { ...s, brick: { run: min, pace: RT.pace ? { lo: Math.round(RT.pace / 0.88), hi: Math.round(RT.pace / 0.78) } : null },
           name: `${s.name} + brick run`, dur: s.dur + min, tss: s.tss + Math.round(min / 60 * 0.74 * 0.74 * 100),
           desc: `${s.desc} Brick: straight off the bike, ${min} min easy run (${rng}) to get used to running on tired legs.` };
}

// ── Morning brief (B14 v2) ────────────────────────────────────────────────────
// model.brief: the morning notification, built from the same readiness, sleep score and (already adjusted) plan as the
// Coach tab, so the phone only has to show it. { title, lines[] (at most 4), adjusted, reason?, fresh, lastHealth }.
//   fresh: last night is there (sleep, overnight HRV or lowest overnight HR filed under today).
//   Stale (newest health day before yesterday): one line says since when, no readiness or sleep line.
//   adjusted: today's session was changed by readiness, how you feel, illness or your hours; reason = the short cause.
// Copy rules as the first screen: short, "1 h 15" / "40 min", no emoji, no medical claims. German and plain terms come
// from the usual output passes (_deOut / _plainify): every template below has its _DE_T entry.
const _BRIEF_BAD = { hrv: 'HRV low', rhr: 'resting HR up', sleep: 'short sleep', resp: 'breathing rate up', temp: 'wrist temperature up', sleepq: 'restless sleep' };
const _BRIEF_KEYS = ['VO2max', 'threshold', 'sweet spot', 'anaerobic', 'gravel', 'tempo', 'hill'];
const _BRIEF_OTHER = ['endurance ride', 'long ride', 'the planned ride', 'easy run', 'long run', 'the planned run'];
function _briefNight(h) { return !!h && (h.sleep > 0 || h.hrvn > 0 || h.hrmin > 0); }
// the main driver of the readiness level, at most two signals ("HRV low, resting HR up"); green: "HRV normal"
function _briefDriver(R) {
  const items = R.items || [];
  if (R.level === 'g') return items.some(i => i.key === 'hrv7' || i.key === 'hrv') ? 'HRV normal' : 'signals normal';
  const bad = items.filter(i => i.level === 'a' || i.level === 'r').sort((a, b) => (a.level === 'r' ? 0 : 1) - (b.level === 'r' ? 0 : 1));
  const keys = [...new Set(bad.map(i => i.key === 'hrv7' ? 'hrv' : i.key))].filter(k => _BRIEF_BAD[k]);
  return keys.length ? keys.slice(0, 2).map(k => _BRIEF_BAD[k]).join(', ') : 'signals down';
}
// "3×12 min" from a key session's structure (null for sets of short efforts)
function _briefReps(st) {
  if (st && st.blocks && st.blocks.every(b => b.reps === 1 && !b.sub)) return st.blocks.every(b => b.m) ? `${st.blocks.map(b => b.m).join('-')} m`   // B91: run distances
    : st.blocks.every(b => b.onS % 60 === 0) ? `${st.blocks.map(b => b.onS / 60).join('-')} min` : null;   // pyramid, descending blocks
  if (!st || !st.reps || st.sub || st.blocks) return null;
  return `${st.reps}×${st.m ? `${st.m} m` : st.onS != null ? _secTxt(st.onS) : `${st.on} min`}`;
}
// the session's target in words: "at 279–298 W", "under 150 W", "over 172 bpm", "by feel"
function _briefTarget(s, hr) {
  const t = s.sport === 'run' && s.pace && !(hr && s.hr) ? s.pace : hr ? (s.hr || s.pw) : (s.pw || s.hr);
  if (!t) return null;
  const m = /^([<>≤≥]) ?([\d:–]+(?: ?– ?[\d:]+)? (?:W|bpm|\/km))/.exec(t) || /^()([\d:]+ ?– ?[\d:]+ (?:W|bpm|\/km))/.exec(t);
  if (m) return m[1] === '<' || m[1] === '≤' ? `under ${m[2]}` : m[1] ? `over ${m[2]}` : `at ${m[2]}`;
  return /^by feel/.test(t) ? 'by feel' : null;
}
// what replaced the planned session, in the words of the templates (_BRIEF_KEYS / _BRIEF_OTHER)
function _briefWas(c, code) {
  const run = _isRunCode(code) || c._sport === 'running', base = (String(code).match(/^(ENDR|LONGR|END|LONG)\d+$/) || [0, code])[1];
  if (_KEY_SHORT[base]) return _KEY_SHORT[base];
  if (/^LONG/.test(base)) return run ? 'long run' : 'long ride';
  if (/^END/.test(base)) return run ? 'easy run' : 'endurance ride';
  return run ? 'the planned run' : 'the planned ride';
}
function _brief(c, today, P, RS, SC, day, card) {
  const H = _healthIndex(c), R = P.readiness, bx = (P.short && P.short.brief) || {};
  let last = null;
  for (let i = 0; i <= 60 && !last; i++) { const d = _addDays(today, -i), h = H[d]; if (_briefNight(h) || (h && (h.hrv > 0 || h.rhr > 0))) last = d; }
  const fresh = _briefNight(H[today]), stale = !last || last < _addDays(today, -1);
  const lines = [];
  if (stale) lines.push(last ? `No health data since ${_fmtDay(last)}` : 'No health data yet');
  else if (!fresh) lines.push('No sleep data from last night yet');
  if (!stale && R.hasData) lines.push(`Readiness ${{ g: 'good', a: 'reduced', r: 'low' }[R.level] || 'unclear'}: ${_briefDriver(R)}`);
  else if (!stale && R.confidence === 'low') lines.push('Readiness: not enough history yet');
  const sl = SC && SC.sleep;
  if (fresh && sl && sl.hours > 0) {
    const dd = (sl.drivers || []).find(d => d.key === 'debt'), debt = dd ? parseFloat(dd.value) : 0, m5 = h => _durTxt(Math.round(h * 12) * 5);
    lines.push(`Sleep ${m5(sl.hours)} of ${m5(sl.need)}` + (debt >= 0.5 ? ` · debt ${debt.toFixed(1)} h` : ''));
  }
  // the session (post-adjustment plan) and the title
  const s = day && day.sess, hr = !!c._hr;
  let what = null, line = null;
  if (!day) what = null;
  else if (day.eventRole === 'race' && day.event) { what = `Race day: ${day.event.name}`; line = card && card.reason; }
  else if (day.status === 'today-done') { what = 'Done for today'; line = card && card.reason; }
  else if (!s || s.code === 'REST') what = 'Rest day';
  else {
    const reps = s.key && !s.test && _KEY_SHORT[s.code] ? _briefReps(s.struct) : null, tg = _briefTarget(s, hr);
    const kn = s.key && !s.test && _KEY_SHORT[s.code];
    what = kn ? (reps ? `${kn.charAt(0).toUpperCase()}${kn.slice(1)} ${reps}` : `${kn.charAt(0).toUpperCase()}${kn.slice(1)}`) : s.name;
    line = [[reps, tg].filter(Boolean).join(' ') || null, s.minutes ? _durTxt(s.minutes) : null].filter(Boolean).join(' · ') || null;
  }
  if (line) lines.push(_clip(line, 90));
  // today's change, only when the plan really changed (illness, hours, readiness or how you feel)
  let act = null, why = null;
  const rx = bx.rx, live = day && day.status === 'today';
  const cause = bx.src === 'feel' || bx.src === 'both' ? 'you feel off' : R.hasData ? _briefDriver(R) : null;
  if (live && bx.ill) { act = { body: 'rest today', neck: 'easy spin at most', return: 'easing back in' }[bx.ill]; why = 'you reported being sick'; }
  else if (live && bx.capNote) { act = bx.capNote.replace(/[.:].*$/, ''); act = act.charAt(0).toLowerCase() + act.slice(1); why = null; }
  else if (live && bx.off) { act = 'rest day'; why = 'no time today'; }
  else if (live && rx && ['moved', 'nomove', 'rec', 'keyreduced'].includes(rx.kind)) {
    const easy = s && s.code === 'RECR' ? 'easy jog' : 'easy spin', to = rx.kind === 'moved' ? P.plan.find(p => p.i === rx.to) : null;
    act = rx.kind === 'keyreduced' ? 'main set cut by a third'
        : `${easy} instead of ${_briefWas(c, rx.key || rx.cur)}` + (rx.kind === 'moved' && to ? `, moved to ${_fmtDay(to.date, 'wd')}` : '');
    why = cause;
  }
  if (act) lines.push(`Adjusted: ${act}` + (why ? ` · ${why}` : ''));
  const ready = R.hasData && !stale && RS && RS.score != null ? `${RS.bandLabel} ${RS.score}` : null;
  const title = what && /^Race day/.test(what) ? what : [ready, what].filter(Boolean).join(' · ') || 'Today';
  return { title: _clip(title, 60), lines: lines.slice(0, 4), adjusted: !!act, reason: act ? (why || undefined) : undefined,
           fresh, lastHealth: last };
}

// ── Public: full view model for a given "today" ───────────────────────────────
// ── Glance block (UX PR 1) ────────────────────────────────────────────────────
// week: training done against the week target (percent), what the remaining plan brings it to, and key sessions.
//   keyPlanned = key sessions planned this week: past ones from the compliance records (done or missed),
//   today's and later ones from the plan. keyDone = those ridden with the work (completed, partly done or too hard; not missed or too easy).
// form: TSB with fixed zones, the same limits as the form KPI plus one for long breaks:
//   <= -30 overreaching · to -10 productive · to +5 neutral · to +25 fresh · above +25 detraining (label 'Very fresh')
const _FORM_ZONE = [[-30, 'overreaching', 'Overreaching'], [-10, 'productive', 'Productive'], [5, 'neutral', 'Neutral'],
                    [25, 'fresh', 'Fresh'], [Infinity, 'detraining', 'Very fresh']];
function _formZone(tsb) { const z = _FORM_ZONE.find(([hi]) => tsb <= hi); return { zone: z[1], label: z[2] }; }
function _glance(c, S, P, COMP, expected, tsb, ctlDelta7, ctl) {
  const mon = _mondayOf(S.today), target = Math.round(P.target), done = Math.round(P.doneTss);
  const keyDays = new Map();                           // planned date -> ridden?
  for (const r of COMP.sessions) {
    if (!r.key || r.plannedDate < mon || r.plannedDate > S.today) continue;
    keyDays.set(r.plannedDate, keyDays.get(r.plannedDate) || (r.status !== 'missed' && r.status !== 'tooeasy'));
  }
  for (const p of P.plan) if (p.date >= S.today && p.sess && p.sess.key && !keyDays.has(p.date)) keyDays.set(p.date, false);
  const pct = x => target > 0 ? Math.round(100 * x / target) : null;
  const t = Math.round(tsb), fz = _formZone(tsb);   // zone from the unrounded value, like the form KPI
  return {
    week: { pct: pct(done), plannedPct: pct(Math.round(expected)), done, target, expected: Math.round(expected),
            keyDone: [...keyDays.values()].filter(Boolean).length, keyPlanned: keyDays.size },
    form: { tsb: t, zone: fz.zone, label: fz.label, ctl: Math.round(ctl), ctlDelta7: +ctlDelta7.toFixed(1) },
  };
}

// Fitness hero (Fitness tab): fitness now, 6 weeks ago and the 43 daily values between (sparkline). Same load model as glance.form.
function _fitnessTrend(S) {
  const now = S.byDate[S.today];
  if (!now) return undefined;
  const ago = S.byDate[_addDays(S.today, -42)], spark = [];
  for (let i = 42; i >= 0; i--) { const r = S.byDate[_addDays(S.today, -i)]; spark.push(r ? +r.ctl.toFixed(1) : null); }
  return { ctl: Math.round(now.ctl), ctl42: ago ? Math.round(ago.ctl) : null, delta42: ago ? +(now.ctl - ago.ctl).toFixed(1) : null, spark };
}

// ── Season plan (B59) ─────────────────────────────────────────────────────────
// model.season: this week and the weeks ahead, to the last A or B race plus one recovery week, at least 12 and at
// most 26 weeks. Week 0 is the Coach tab's week (the same _coachPlan result). Every later week is the same
// _coachPlan run on its Monday, on a projected load series: the days before it carry the planned load of the weeks
// before it (sessions + your usual commuting, none on blocked days), as if you ride the plan. So week types,
// recovery weeks (after the build streak of your rhythm, B81), phases, taper, race weeks, ramp limits and your inputs (blocks, easy
// weeks, hours, long-ride day, moves, skips) follow exactly the rules of the current week. What a projection cannot
// know (readiness, how you feel, illness not reported yet, the weather, an FTP test) is left out of future weeks.
const SEASON_MIN = 12, SEASON_MAX = 26;
const _KC = 1 - Math.exp(-1 / 42), _KA = 1 - Math.exp(-1 / 7);
const _SEASON_TL = { build: 'Build week', maintain: 'Maintain week', recovery: 'Recovery week', peak: 'Peak week', taper: 'Taper week' };
const _PHASE_LBL = { base: 'Base', build: 'Build', peak: 'Peak', taper: 'Taper', race: 'Race', recovery: 'Recovery' };
// the days of one planned week, as "tap a week" shows them
// Sport of a planned session for the apps: bike | run | multi (a multisport race) | null (rest day)
const _sessSport = s => !s || s.base === 'REST' ? null : s.race ? (RUN_EV.includes(s.sport) ? 'run' : MULTI_EV.includes(s.sport) ? 'multi' : 'bike') : s.sport || 'bike';
// The extra (core / strength / mobility) of a planned day, identical for week days and season days
const _extraOut = x => x ? { code: x.code, name: x.name, zone: x.zone, dur: _fmtH(x.dur * 60),
                             minutes: x.dur, desc: x.desc, exercises: x.exercises, rounds: x.rounds,
                             step: x.step, deload: x.deload, maintenance: x.maintenance,
                             place: x.place, block: x.block, why: x.why, level: x.level } : null;
function _seasonDays(c, Pw) {
  return Pw.plan.map(p => {
    const s = p.sess, bl = Pw.user.off[p.date] || null;
    return {
      date: p.date, label: _fmtDay(p.date), weekday: _fmtDay(p.date, 'wd'), status: p.status,
      sess: s ? { code: s.base, name: s.name, zone: s.zone, zi: s.zi, key: !!s.key, race: !!s.race,
                  minutes: s.dur, dur: s.dur ? _fmtH(s.dur * 60) : null, tss: s.tss, desc: s.desc, pw: s.pw || null, hr: s.hr || null,
                  struct: s.struct || null, short: !!s.short, level: s.level, levelText: s.levelText, late: s.late,
                  cadence: s.cadence || undefined, venue: s.venue || undefined, format: s.format || undefined,
                  sport: _sessSport(s), pace: s.pace || undefined, targets: s.targets || undefined, brick: s.brick || undefined } : null,   // B85, as on the Coach tab
      done: p.done.filter(a => a.kind === 'training').map(a => ({ id: a.id, name: a.name, type: _classify(a, c).type, minutes: Math.round(a.mt / 60), tss: Math.round(a.tss) })),
      extra: _extraOut(p.extra),   // same fields as the week days, so the Plan tab can open the full session
      adj: p.adj, off: bl, cap: p.cap, ill: p.ill || null,
      eventRole: p.role || null, event: p.evs ? _evOut(p.evs[p.evs.length - 1]) : null,
    };
  });
}
function _season(c, S, P, acts, weeks, d6) {
  const today = S.today, mon0 = _mondayOf(today), EV = c._events || [], FB = _feedback(c);
  const fut = EV.filter(e => (e.prio === 'A' || e.prio === 'B') && e.date >= today);
  const lastR = fut.length ? fut[fut.length - 1] : null;
  let n = SEASON_MIN;
  if (lastR) n = Math.max(n, _span(mon0, _mondayOf(lastR.date)) / 7 + 2);          // race week + one recovery week
  const beyond = n > SEASON_MAX; n = Math.min(n, SEASON_MAX);
  // projected load series: the real days before today, then the plan
  const ser = S.s.filter(x => x.date < today).map(x => ({ ...x }));
  const by = Object.fromEntries(ser.map(x => [x.date, x]));
  let st = ser.length ? ser[ser.length - 1] : { ctl: 0, atl: 0 };
  const push = (d, tss) => { st = { date: d, tss, train: tss, ctl: st.ctl + (tss - st.ctl) * _KC, atl: st.atl + (tss - st.atl) * _KA }; ser.push(st); by[d] = st; };
  const commDay = (P.commuteWk || 0) / 7;
  const comm = d => FB.blocked(d) ? 0 : commDay;
  const mins = p => (p.sess && p.sess.dur ? p.sess.dur : 0) + p.done.filter(a => a.kind === 'training').reduce((x, a) => x + (a.mt || 0) / 60, 0);
  // the projection context: no health data, weather, FTP test or compliance history (a week ahead can't know them)
  const c2 = { ...c, health: [], _hIdx: null, weather: null, _ftpInfo: null, _compHist: [], _noComp: true, _proj: true };
  // an illness you have not closed with "well again" is assumed over by next Monday (then the usual easy days back)
  const wellBy = FB.open ? _addDays(mon0, 7) : null;
  if (wellBy) c2._wellBy = wellBy;
  const proj = weeks.filter(w => w.mon < mon0).map(w => ({ mon: w.mon, dCtl: w.dCtl, tssCommute: w.tssCommute, core: w.core }));
  let recent = weeks.filter(w => w.mon < mon0).slice(-4);
  const recentTss = recent.length ? recent.reduce((x, w) => x + w.tss, 0) / recent.length : null;
  const recentH = recent.length ? recent.reduce((x, w) => x + w.hTrain, 0) / recent.length : null;
  const out = [], days = {};
  for (let w = 0; w < n; w++) {
    const mon = _addDays(mon0, 7 * w), prev = by[_addDays(mon, -1)] || st;
    let Pw;
    if (w === 0) Pw = P;
    else {
      c2._phase = EV.length ? _phase(EV, mon, prev.ctl) : null;
      Pw = _coachPlan(c2, { s: ser, byDate: by, today: mon }, acts, proj, d6);
    }
    let tssW = 0, comW = 0;
    Pw.plan.forEach(p => {
      if (w === 0 && p.date < today) return;                     // already in the series
      if (w === 0 && p.status === 'today-done') { const t = (S.byDate[p.date] || { tss: 0 }).tss; push(p.date, t); return; }
      const t = (p.sess ? p.sess.tss : 0) + comm(p.date);
      comW += comm(p.date); push(p.date, t);
    });
    const end = by[_addDays(mon, 6)];
    let a7 = 0, a28 = 0, nB = 0;                                  // end-of-week ACWR, blocked days as in _coachPlan
    for (let i = 0; i < 28; i++) { const d = _addDays(mon, 6 - i), t = (by[d] || { tss: 0 }).tss; if (i < 7) a7 += t; a28 += t; if (FB.blocked(d) || ['neck', 'body'].includes(FB.illness(d))) nB++; }
    const acwr = nB >= 3 ? (28 - nB >= 7 && a28 > 0 ? a7 / (a28 / (28 - nB) * 7) : null) : a28 > 0 ? a7 / (a28 / 4) : null;
    for (let i = 0; i < 7; i++) tssW += by[_addDays(mon, i)] ? by[_addDays(mon, i)].tss : 0;
    // the recovery rhythm: the Coach tab counts a week as a build week when fitness rose by 2 or more; a planned build
    // week counts as one here too (the projected rise flattens as fitness approaches the planned load)
    proj.push({ mon, dCtl: Pw.type === 'build' && !Pw.user.blocked ? Math.max(2, end.ctl - prev.ctl) : end.ctl - prev.ctl, tssCommute: w === 0 ? (P.doneTss - P.doneTrainTss) + comW : comW,
                core: Pw.plan.filter(p => p.extra || p.coreDone).length });
    days[mon] = _seasonDays(c, Pw);
    // the week's summary
    const keySessions = [];
    Pw.plan.forEach(p => {
      if (p.sess && p.sess.key) keySessions.push({ date: p.date, weekday: _fmtDay(p.date, 'wd'), code: p.sess.base, name: p.sess.name, minutes: p.sess.dur, done: false, level: p.sess.level });
      p.done.filter(a => a.kind === 'training' && _classify(a, c).key)
        .forEach(a => keySessions.push({ date: p.date, weekday: _fmtDay(p.date, 'wd'), code: null, name: _classify(a, c).type, minutes: Math.round(a.mt / 60), done: true }));
    });
    keySessions.sort((a, b) => a.date.localeCompare(b.date));
    const L = Pw.plan.find(p => p.sess && p.sess.base === 'LONG');
    const races = EV.filter(e => e.date >= mon && e.date <= _addDays(mon, 6))
      .map(e => ({ id: e.id, name: e.name, priority: e.prio, date: e.date, weekday: _fmtDay(e.date, 'wd'), sport: e.sport }));
    const hours = Pw.plan.reduce((x, p) => x + mins(p), 0) / 60;
    // planned hours per sport (done trainings included, like plannedHours); a brick splits into its bike and run part, a multisport race in halves
    const hs = { bike: 0, run: 0 };
    Pw.plan.forEach(p => {
      const s = p.sess, m = s && s.dur ? s.dur : 0, k = _sessSport(s);
      if (s && s.brick) { hs.run += s.brick.run; hs.bike += m - s.brick.run; }
      else if (k === 'run') hs.run += m; else if (k === 'multi') { hs.run += m / 2; hs.bike += m / 2; } else hs.bike += m;
      p.done.filter(a => a.kind === 'training').forEach(a => { hs[_isRun(a) ? 'run' : 'bike'] += (a.mt || 0) / 60; });
    });
    const planned = w === 0 ? P.doneTss + P.plannedTss + Math.max(0, P.commuteWk - (P.doneTss - P.doneTrainTss)) : tssW;
    const U = Pw.user, notes = [];
    if (U.easy) notes.push('You marked this week as easy: a recovery week.');
    if (U.reentry) notes.push(`Re-entry after your ${U.reentry.days}-day break: one key session, the build continues the week after.`);
    if (U.illReentry && w > 0) notes.push('Re-entry after being ill: easy days first, intervals once you are back.');
    if (U.blocked) notes.push(`${U.blocked} day${U.blocked === 1 ? '' : 's'} blocked: the target is scaled to the days left.`);
    if (U.hours) notes.push(`Fitted to your ${_durTxt(U.hours.hours * 60)}: ${U.hours.cut.join(', ')}.`);
    U.moves.forEach(m => notes.push(m.note));
    Pw.plan.filter(p => p.sess && p.sess.race && p.adj && /inside your/.test(p.adj)).forEach(p => notes.push(_firstSentence(p.adj)));
    if (FB.easyWeeks.has(mon) && !U.easy && Pw.type !== 'recovery') notes.push(`Your easy-week request is not applied: ${Pw.type === 'taper' ? 'race and taper weeks stay as they are' : 'this week is already easy'}.`);
    const phase = Pw.wpKey || null, rw = races.find(r => r.priority === 'A') || races.find(r => r.priority === 'B') || races[0];
    const typeLabel = U.reentry || (U.illReentry && w > 0) ? 'Re-entry week' : Pw.type === 'taper' && Pw.raceWeek ? 'Race week' : _SEASON_TL[Pw.type];
    const offAll = Pw.plan.every(p => U.off[p.date]);
    const label = _clip(offAll ? `${BLOCK_LABEL[(FB.blocked(mon) || FB.blocked(_addDays(mon, 6)) || { reason: 'other' }).reason]} · no training`
                        : rw ? `${typeLabel.replace(' week', '')} · ${rw.name}`
                        : `${typeLabel.replace(' week', '')} · ${_durTxt(hours * 60)} · ${keySessions.length} key`, 40);
    out.push({
      monday: mon, sunday: _addDays(mon, 6), label: _fmtDay(mon, 'dm'), short: label, index: w, projected: w > 0, current: w === 0,
      hoursBySport: { bike: +(hs.bike / 60).toFixed(1), run: +(hs.run / 60).toFixed(1) },
      phase, phaseLabel: phase ? _PHASE_LBL[phase] : null, weekType: offAll ? 'break' : Pw.type, typeLabel: offAll ? 'Break' : typeLabel,
      reason: (Pw.why.find(t => /^\*\*/.test(t)) || '').replace(/\*\*/g, ''),
      targetTss: Math.round(Pw.target), plannedTss: Math.round(planned), plannedHours: +hours.toFixed(1),
      vsRecent: recentTss ? +(planned / recentTss).toFixed(2) : null,
      keySessions, longRide: L ? { date: L.date, weekday: _fmtDay(L.date, 'wd'), minutes: L.sess.dur } : null,
      races, race: rw || null, recovery: Pw.type === 'recovery',
      ctl: +end.ctl.toFixed(1), tsb: +(end.ctl - end.atl).toFixed(1), acwr: acwr != null ? +acwr.toFixed(2) : null,
      dCtl: +(end.ctl - prev.ctl).toFixed(1), dist: Pw.dist ? { low: Pw.dist.low, mid: Pw.dist.mid, high: Pw.dist.high } : null,
      notes: notes.map(t => _clip(t, 160)),
      userAdjusted: { easy: !!U.easy, reentry: !!U.reentry, blockedDays: U.blocked, hours: FB.hoursWeek(mon), hoursCut: !!U.hours,
                      longDay: U.longDay != null, moved: U.moves.filter(m => m.ok).length, moveRejected: U.moves.filter(m => !m.ok).length,
                      skipped: Pw.plan.filter(p => FB.skips.has(p.date) && !FB.blocked(p.date)).length,
                      any: !!(U.easy || U.reentry || U.blocked || U.hours || U.moves.length || Pw.plan.some(p => FB.skips.has(p.date))) },
    });
  }
  // months: a week belongs to the month of its Thursday
  const months = [];
  for (const wk of out) {
    const th = _addDays(wk.monday, 3), key = th.slice(0, 7);
    let m = months.find(x => x.month === key);
    if (!m) { const d = new Date(th + 'T12:00:00'); m = { month: key, label: `${_MNL[d.getMonth()]} ${d.getFullYear()}`, weeks: [], plannedTss: 0, plannedHours: 0, targetTss: 0,
                                                       phases: [], races: [], recoveryWeeks: 0, keySessions: 0, blockedDays: 0 }; months.push(m); }
    m.weeks.push(wk.monday); m.plannedTss += wk.plannedTss; m.plannedHours += wk.plannedHours; m.targetTss += wk.targetTss;
    if (wk.phase && !m.phases.includes(wk.phase)) m.phases.push(wk.phase);
    wk.races.forEach(r => m.races.push({ name: r.name, priority: r.priority, date: r.date }));
    m.recoveryWeeks += wk.recovery ? 1 : 0; m.keySessions += wk.keySessions.length; m.blockedDays += wk.userAdjusted.blockedDays;
  }
  months.forEach(m => { m.plannedHours = +m.plannedHours.toFixed(1); m.short = _clip(`${m.label} · ${_durTxt(m.plannedHours * 60)}${m.races.length ? ` · ${m.races.length} race${m.races.length > 1 ? 's' : ''}` : ''}`, 40); });
  const notes = ['This week is the Coach tab. The weeks after it are a projection: they assume you ride the plan and update after every ride.',
                 'Readiness, illness, the weather and FTP tests only change a week when it comes.'];
  if (wellBy) notes.push(`Assumes you're well again by ${_fmtDay(wellBy)}. Tell the app when you are, and the weeks ahead update.`);
  if (beyond) notes.push(`Races more than ${SEASON_MAX} weeks out are not shown yet.`);
  if (!lastR) notes.push(`No A or B race planned: the next ${SEASON_MIN} weeks follow your build and recovery rhythm (${P.rhythm.label}).`);
  return {
    season: {
      from: mon0, to: _addDays(mon0, 7 * n - 1), horizonWeeks: n, basis: lastR ? 'race' : 'default',
      race: lastR ? _evOut({ e: lastR, m: _evMode(lastR, EV, (S.byDate[_addDays(mon0, -1)] || S.s[0]).ctl) }) : null,
      recent: { weekTss: recentTss != null ? Math.round(recentTss) : null, weekHours: recentH != null ? +recentH.toFixed(1) : null, weeks: recent.length },
      weeks: out, months, notes,
      rhythm: { n: P.rhythm.n, label: P.rhythm.label, source: P.rhythm.source, why: P.rhythm.why, text: `${P.rhythm.label} rhythm: ${P.rhythm.why}.` },
      inputs: { longDay: FB.longDay, hoursDefault: FB.hoursDefault,
                hoursWeeks: Object.keys(FB.hoursByWeek).filter(m => m >= mon0).sort().map(m => ({ monday: m, hours: FB.hoursByWeek[m] })),
                blocks: FB.blocks.filter(b => b.to >= mon0).map(b => ({ ...b })), easyWeeks: [...FB.easyWeeks].filter(m => m >= mon0).sort(),
                moves: FB.moves.filter(m => m.from >= today), skips: [...FB.skips].filter(d => d >= today).sort() },
    },
    days,
  };
}

function _seasonWeek(c, monday, todayIso, opts) {
  c._lang = _lang(c, opts);
  if (!_isoOk(monday)) return null;
  const mon = _mondayOf(monday);
  const M = _model(c, todayIso);
  const wk = M.season && M.season.weeks.find(w => w.monday === mon);
  const days = c._seasonDays && c._seasonDays[mon];
  return wk && days ? _outFor(c, { monday: mon, week: wk, days }) : null;
}
function model(c, todayIso, opts) {
  c._lang = _lang(c, opts);
  const M = _model(c, todayIso);
  if (c._lang === 'de') return _deOut(c, M, c._terms);
  return c._terms === 'plain' ? _plainModel(M) : M;
}
// seasonWeek / raceDay output: German (B26) or plain terms (B65) or as is
function _outFor(c, out) { return c._lang === 'de' ? _deOut(c, out, c._terms) : _plainFor(c, out); }
function _model(c, todayIso) {
  const todayD = todayIso || _iso(new Date());
  _sportPrep(c, todayD);                         // B85: sport mode, run thresholds, run load (before the compliance re-runs copy c)
  const COMP = _compRun(c, todayD);              // before anything else: it runs the plan for earlier days (copies of c)
  if (!c._noComp) c._compHist = COMP.all || COMP.sessions;
  const S = _coachSeries(c, todayD);
  const PR = _prefs(c);
  c._L = PR.L; c._Lm = PR.m; c._pref = PR.pref; c._terms = PR.terms; c._focus = PR.focus;
  c._style = PR.style; c._crunch = PR.crunch; c._rhythmPref = PR.rhythm;          // B80, B81
  c._venuePref = PR.venue;                                                         // B82
  c._hr = _mode(c) === 'hr';
  c._ftpInfo = _ftpInfo(c, S.today);
  // Races (B08): season phase from the next A race; a run as the A race switches the plan to heart rate.
  const EV = _events(c), ctlMon = (S.byDate[_addDays(_mondayOf(S.today), -1)] || S.s[0]).ctl;
  const PH = EV.length ? _phase(EV, S.today, ctlMon) : null;
  c._events = EV; c._phase = PH; _evOut.today = S.today; _evOut.ctl = ctlMon;
  c._runFocus = c._sport === 'cycling' && !!(PH && RUN_EV.includes(PH.ev.sport) && PH.key !== 'recovery');   // B85: running / both plan runs themselves
  const runHr = c._runFocus && !c._hr;
  if (c._runFocus) c._hr = true;
  let modeNote = PR.pref === 'power' && !c.ftp
      ? 'You prefer power, but there is no FTP yet (no rides with a power meter): heart-rate targets until there is.'
    : PR.pref === 'power' && c.power_rides_60d === 0
      ? `You prefer power, but there were no rides with power in the last 60 days: FTP ${Math.round(c.ftp)} W may be out of date.`
    : PR.pref === 'hr' ? 'Heart-rate mode chosen in your settings.' : null;
  if (runHr) modeNote = 'Your A race is a run: heart-rate targets until it is done.';
  // core / strength sessions don't count as riding (no zones, no load verdicts)
  const acts = c.activities.map(a => STRENGTH.includes(a.sport_type) && a.kind !== 'commute' ? { ...a, kind: 'strength' } : a);
  c._coreTarget = _feedback(c).coreTarget;
  const mon = _mondayOf(S.today);
  const mons = [];
  for (let m = _mondayOf(c.window_start); m <= mon; m = _addDays(m, 7)) mons.push(m);
  const weeks = mons.map(m => _weekStats(m, acts, S, c));
  const done6 = weeks.filter(w => w.mon < mon);
  const b6 = [0, 0, 0]; done6.forEach(w => w.bands.forEach((v, i) => b6[i] += v));
  const bt6 = b6[0] + b6[1] + b6[2];
  let hiMixed = 0;
  done6.forEach(w => w.tr.forEach(a => { if (/mixed/i.test(_classify(a, c).type)) hiMixed += _bands(a, c)[2]; }));
  const d6 = bt6 ? { low: b6[0] / bt6, mid: b6[1] / bt6, high: b6[2] / bt6, unstructured: b6[2] ? hiMixed / b6[2] : 0 }
                 : { low: null, mid: null, high: null, unstructured: 0 };
  c._prog = _progression(c, S, acts, S.today);   // B76: level per family, from history only
  // session variants: the plan uses the level as of Monday, so a ride during the week does not change this week's sessions
  c._progMon = mon === S.today ? c._prog : _progression(c, S, acts, mon);
  c._load = _sportLoad(c, S, acts); c._loadMon = mon;   // B85: fitness / fatigue per sport
  c._lvlRun = _runProg(c, acts, S.today, c._load.run.ctl);
  c._lvlRunMon = mon === S.today ? c._lvlRun : _runProg(c, acts, mon, c._load.run.ctl);   // B91: the plan's run levels as of Monday
  c._runHist = acts.some(a => _isRun(a) && a.kind !== 'commute' && a.date >= _addDays(S.today, -42) && a.date <= S.today);   // runs in the last 6 weeks
  c._durab = _durability(c, S.today);            // B78: before the plan (it orders the gravel sessions)
  _fmtSetup(c, S.today);                         // session formats: limiter and rotation inputs (after durability)
  c._rhythm = _rhythm(c, S, acts, mon);         // B81: once per model; the season's projected weeks use the same rhythm
  const P = _coachPlan(c, S, acts, weeks, d6);
  const grvOn = c._grvOn;
  // B80: time-crunched is suggested (never switched on) at 6 h a week or less: the last 4 weeks, or your hours setting
  const rec4 = done6.slice(-4), hDef = _feedback(c).hoursDefault;
  const recentH = rec4.length ? rec4.reduce((x, w) => x + w.hTrain, 0) / rec4.length : null;
  const crunchSuggested = (hDef != null ? hDef <= CRUNCH_HOURS : recentH != null && recentH <= CRUNCH_HOURS) && !PR.crunch;
  const week = { style: PR.style, styleLabel: STYLE_LABEL[PR.style], styleOptions: STYLE_PREFS.map(k => ({ key: k, label: STYLE_LABEL[k] })),
                 timeCrunched: PR.crunch, crunchApplied: P.crunch, crunchSuggested,
                 crunchNote: crunchSuggested ? `You train about ${_durTxt(Math.round((hDef != null ? hDef : recentH) * 60))} a week: time-crunched mode may suit you (Settings → Training).` : null,
                 rhythm: { ...P.rhythm, setting: PR.rhythm, text: `${P.rhythm.label}: ${P.rhythm.why}.` },
                 venue: { setting: PR.venue, options: VENUE_PREFS,
                          days: P.venue.map(v => ({ ...v, text: _venueText(v) })) },   // B82
                 dist: P.dist };                        // the Coach week's value (the season re-runs the planner)
  const TRM = _trends(c, S.today);
  const SEA = c._noComp ? null : _season(c, S, P, acts, weeks, d6);        // B59; not in the compliance re-runs
  if (SEA) c._seasonDays = SEA.days;

  // status KPIs
  const now = S.byDate[S.today], wkAgo = S.byDate[_addDays(S.today, -7)] || now;
  const tsb = now.ctl - now.atl;
  const cur = weeks[weeks.length - 1];
  const kpis = [
    { key: 'ctl', label: 'Fitness', short: 'CTL', value: now.ctl.toFixed(0), sub: `${_sgn(now.ctl - wkAgo.ctl)} in 7 days`,
      level: now.ctl - wkAgo.ctl > 7 ? 'r' : now.ctl - wkAgo.ctl >= 0 ? 'g' : 'n' },
    { key: 'atl', label: 'Fatigue', short: 'ATL', value: now.atl.toFixed(0), sub: '7-day load', level: 'n' },
    { key: 'tsb', label: 'Form', short: 'TSB', value: _sgn(tsb, 0),
      sub: tsb > 5 ? 'fresh' : tsb > -10 ? 'neutral' : tsb > -30 ? 'productive fatigue' : 'overreaching',
      level: tsb > 5 ? 'g' : tsb > -10 ? 'n' : tsb > -30 ? 'g' : 'r' },
    { key: 'acwr', label: 'Load ratio', short: 'ACWR', value: cur.acwr != null ? cur.acwr.toFixed(2) : '—',
      sub: cur.acwr == null ? '7 d vs 28 d' : cur.acwr > 1.5 ? 'spike' : cur.acwr > 1.3 ? 'rising fast' : cur.acwr >= 0.8 ? 'safe band' : 'below usual',
      level: cur.acwr == null ? 'n' : cur.acwr > 1.5 ? 'r' : cur.acwr > 1.3 || cur.acwr < 0.8 ? 'a' : 'g' },
    { key: 'mix', label: '6-week mix', short: 'MIX', value: d6.low != null ? `${_pct(d6.low)} · ${_pct(d6.mid)} · ${_pct(d6.high)}` : '—',
      sub: 'easy · Z3 · Z4+ (target 80 · 10 · 10)', level: d6.low == null ? 'n' : d6.low >= 0.75 ? 'g' : d6.low >= 0.65 ? 'a' : 'r',
      bands: d6.low != null ? [d6.low, d6.mid, d6.high] : null },
  ];

  // plan
  const TL = { build: ['g', 'Build week'], maintain: ['n', 'Maintain week'], recovery: ['a', 'Recovery week'],
               peak: ['g', 'Peak week'], taper: ['n', P.raceWeek ? 'Race week' : 'Taper week'] }[P.type];
  const expected = P.doneTss + P.plannedTss + Math.max(0, P.commuteWk - (P.doneTss - P.doneTrainTss));
  const planDays = P.plan.map(p => {
    const trained = p.done.filter(a => a.kind === 'training'), com = p.done.filter(a => a.kind === 'commute');
    const s = p.sess;
    return {
      date: p.date, label: _fmtDay(p.date), weekday: _fmtDay(p.date, 'wd'), dayNum: +p.date.slice(8, 10),
      status: p.status, isToday: p.status === 'today' || p.status === 'today-done', isPast: p.status === 'past',
      rest: (p.status === 'past' || p.status === 'today-done') && !trained.length,
      done: trained.map(a => ({ id: a.id, name: a.name, sport: a.sport_type, type: _classify(a, c).type,
                                dur: _fmtH(a.mt), tss: Math.round(a.tss), if: a.if, compliance: _compOut(COMP.byId[a.id]) })),
      compliance: _compOut(COMP.byPlanned[p.date]),
      commutes: com.length ? { n: com.length, tss: Math.round(com.reduce((x, a) => x + a.tss, 0)) } : null,
      strength: p.done.filter(a => a.kind === 'strength').map(a => ({ id: a.id, name: a.name, dur: _fmtH(a.mt) })),
      extra: _extraOut(p.extra),   // B93 (profile only)
      coreDone: p.coreDone, cap: p.cap, ill: p.ill,
      sess: s ? { code: s.base, name: s.name, zone: s.zone, zi: s.zi, key: s.key,
                  dur: s.dur ? _fmtH(s.dur * 60) : null, minutes: s.dur, tss: s.tss, desc: s.desc,
                  pw: s.pw || null, hr: s.hr || null,
                  alt: P.ranRecently && s.base === 'END' && c._sport === 'cycling' ? `Alternative: easy run ${Math.min(60, s.dur)} min at HR ${s.hr}.` : null,
                  row: p.row || undefined,                                     // B93: indoor rowing alternative (with a rower)
                  adj: p.adj, why: P.short.why[p.i] || null, struct: s.struct || null, short: !!s.short, test: s.test || undefined, reduced: !!s.reduced,
                  level: s.level, levelText: s.levelText, late: s.late,     // B76 progression (absent on easy days)
                  cadence: s.cadence || undefined,                          // B78: "55–65 rpm" when the session has a cadence target
                  format: s.format || undefined,                            // session format (variety): id, label, why
                  venue: s.venue || undefined,                              // B82: indoor | outdoor (bike sessions)
                  sport: _sessSport(s),   // B85: bike | run | multi (null on rest days)
                  pace: s.pace || undefined, targets: s.targets || undefined, brick: s.brick || undefined,
                  workouts: s.workouts && s.workouts.length ? s.workouts : null,
                  fuel: s.fuel || null } : null,
      adj: !s ? p.adj : null,
      event: p.evs ? _evOut(p.evs[p.evs.length - 1]) : undefined,
      eventRole: p.role || undefined,
      weather: p.weather || undefined,                    // forecast, B16 (absent without a home location)
    };
  });
  const plan = {
    type: P.type, typeLabel: TL[1], typeLevel: TL[0], why: P.why, notes: P.notes,
    target: Math.round(P.target), trainTarget: Math.round(P.trainTarget), commuteWk: Math.round(P.commuteWk),
    doneTss: Math.round(P.doneTss), plannedTss: Math.round(P.plannedTss), expected: Math.round(expected),
    pctDone: Math.min(1, P.doneTss / P.target), days: planDays,
    changes: P.changes, feedback: P.feedback,
  };

  // week-row chips (UX 2): the findings that need attention, minus what the week before already showed
  const chipsRaw = weeks.map(_weekChipsRaw), chipsByMon = {};
  weeks.forEach((w, i) => {
    const prev = i ? chipsRaw[i - 1] : [];
    chipsByMon[w.mon] = chipsRaw[i].filter(k => !prev.some(q => q.key === k.key && q.level === k.level))
      .sort((x, y) => (x.level === 'r' ? 0 : 1) - (y.level === 'r' ? 0 : 1)).slice(0, 4).map(k => _clip(k.text, 40));
  });

  // weekly review (newest first) + chart (oldest first)
  const weekRows = [...weeks].reverse().map(w => {
    const v = _weekVerdict(w);
    const g = v.grade;
    return {
      mon: w.mon, label: _fmtDay(w.mon, 'dm'), labelLong: _fmtDay(w.mon, 'dML'), partial: w.partial,
      hTrain: _fmtH(w.hTrain * 3600), hCommute: _fmtH(w.hCommute * 3600), sessions: w.sessions, commutes: w.cm.length,
      tss: Math.round(w.tss), tssTrain: Math.round(w.tssTrain), tssCommute: Math.round(w.tssCommute),
      ctl: +w.ctl.toFixed(1), dCtl: w.dCtl != null ? +w.dCtl.toFixed(1) : null, tsb: +w.tsb.toFixed(1),
      acwr: w.acwr != null ? +w.acwr.toFixed(2) : null, core: w.core,
      low: w.low, mid: w.mid, high: w.high, bands: w.bands,
      keys: w.keys, longest: w.longest ? _fmtH(w.longest) : null, restDays: w.restDays,
      monotony: w.monotony != null ? +w.monotony.toFixed(1) : null, ef: w.ef != null ? +w.ef.toFixed(2) : null,
      hrv: w.hrvAvg != null ? Math.round(w.hrvAvg) : null, rhr: w.rhrAvg != null ? Math.round(w.rhrAvg) : null,
      sleep: w.sleepAvg != null ? +w.sleepAvg.toFixed(1) : null,
      grade: g, gradeLevel: g === 'A' ? 'g' : g === 'B' ? 'n' : g === 'C' ? 'a' : g === 'D' ? 'r' : 'n',
      flags: v.flags.map(([level, badge, text]) => ({ level, badge, text })), text: v.text, chips: chipsByMon[w.mon],
      share: _weekShare(w, c),
    };
  });
  const chart = weeks.map(w => ({ mon: w.mon, label: _fmtDay(w.mon, 'dm') + (w.partial ? ' (now)' : ''), train: Math.round(w.tssTrain),
                                  commute: Math.round(w.tssCommute), ctl: +w.ctl.toFixed(1), tsb: +w.tsb.toFixed(1) }));

  // activity assessment
  const ef = { in: [], out: [] };
  acts.forEach(a => { if (a.ef && a.kind === 'training' && STEADY_TYPES.includes(_classify(a, c).type)) ef[a.trainer ? 'in' : 'out'].push(a.ef); });
  const efNorm = { in: ef.in.length >= 3 ? _median(ef.in) : null, out: ef.out.length >= 3 ? _median(ef.out) : null };
  const actWeeks = [...weeks].reverse().map(w => ({
    mon: w.mon, label: `Week of ${_fmtDay(w.mon, 'dML')}${w.partial ? ' (current)' : ''}`,
    summary: `${w.sessions} session${w.sessions === 1 ? '' : 's'} · ${_fmtH(w.hTrain * 3600)} · TSS ${Math.round(w.tssTrain)}`,
    commuteSummary: w.cm.length ? `${w.cm.length} commutes · ${_fmtH(w.hCommute * 3600)} · TSS ${Math.round(w.tssCommute)}` : null,
    acts: [...w.wa].sort((x, y) => y.start.localeCompare(x.start)).map(a => {
      const k = _classify(a, c);
      const run = /Run/.test(a.sport_type);
      const pace = run && a.dist ? (() => { const p = a.mt / a.dist; return `${Math.floor(p / 60)}:${String(Math.round(p % 60)).padStart(2, '0')} /km`; })() : null;
      return {
        id: a.id, name: a.name, sport: a.sport_type, date: a.date, dayLabel: _fmtDay(a.date), time: a.start.slice(11, 16),
        kind: a.kind, type: k.type, key: k.key,
        verdict: _actVerdict(a, k, c, S, efNorm).map(([level, text]) => ({ level, text })),
        line1: [_fmtH(a.mt), a.dist ? `${a.dist.toFixed(1)} km` : null, a.elev ? `${a.elev} m` : null,
                pace || (a.dist ? `${(a.dist / (a.mt / 3600)).toFixed(1)} km/h` : null)].filter(Boolean).join(' · '),
        line2: [a.np ? `NP ${a.np} W` : null, a.avgw ? `avg ${a.avgw} W` : null, a.if ? `IF ${a.if.toFixed(2)}` : null,
                a.vi ? `VI ${a.vi.toFixed(2)}` : null, `TSS ${Math.round(a.tss)}${a.method !== 'power' ? (a.method === 'hr' ? ' (HR)' : a.method === 'pace' ? ' (pace)' : ' (est.)') : ''}`,
                a.kj ? `${a.kj} kJ` : null].filter(Boolean).join(' · '),
        line3: [a.hr ? `HR ${Math.round(a.hr)} (${c._hr ? `${Math.round(a.hr / _lthr(c) * 100)}% LTHR` : `${Math.round(a.hr / c.max_hr * 100)}%`})` : null, a.ef ? `EF ${a.ef.toFixed(2)}` : null,
                a.cad ? `${a.cad} ${run ? 'spm' : 'rpm'}` : null, a.re ? `RE ${a.re}` : null].filter(Boolean).join(' · '),
        tss: Math.round(a.tss), dur: _fmtH(a.mt), compliance: _compOut(COMP.byId[a.id]),
        zones: a.z ? a.z : (a.hr ? _bands(a, c) : null), zoneKind: a.z ? 'power' : (a.hr ? 'hr' : null),
      };
    }),
  }));

  // Glance block (UX PR 1): the numbers behind the three hero rings, plus the readiness score
  const RS = _readinessScore(c, S.today, P.readiness);
  const glance = _glance(c, S, P, COMP, expected, tsb, now.ctl - wkAgo.ctl, now.ctl);
  // first screen (UX 2, model.todayCard): headline, reason and chips for today, the next session, and what needs attention
  const todayDay = planDays.find(d => d.isToday);
  let todayCard;
  if (todayDay) {
    const tp = P.short.today;
    todayCard = { headline: tp.headline, reason: tp.reason, chips: tp.chips, next: null };
    if (todayDay.status === 'today-done') {
      const pd = P.plan.find(p => p.status === 'today-done'), tr = pd ? pd.done.filter(a => a.kind === 'training') : [];
      const mins = tr.reduce((x, a) => x + a.mt / 60, 0), cmp = todayDay.done.map(d => d.compliance).find(Boolean);
      todayCard.headline = 'Done for today';
      todayCard.reason = _clip(cmp && cmp.short ? cmp.short : tr.length ? `${_durTxt(mins)} ${c._sport === 'running' ? 'run' : 'ridden'}. Eat well and rest up.` : 'Training done. Eat well and rest up.', 90);
      todayCard.chips = [tr.length ? _durTxt(mins) : null, cmp ? cmp.label : null].filter(Boolean);
    }
    const nd = planDays.find(d => d.date > todayDay.date && d.sess && d.sess.code !== 'REST');
    if (nd) {
      const ns = nd.sess;
      todayCard.next = { weekday: nd.weekday, title: _clip(ns.name, 40),
                     sub: _clip([ns.minutes ? _durTxt(ns.minutes) : null, P.short.cond.has(nd.i) ? 'only if you wake up fresh' : ns.race ? 'race' : ns.key ? 'key session' : null]
                                .filter(Boolean).join(' · '), 60) };
    }
  }
  const mixK = kpis.find(k => k.key === 'mix');
  const testDay = planDays.find(d => d.sess && d.sess.test);
  const insights = _insights({ c, d6, mixLevel: mixK.level, R: P.readiness, TRM, FI: c._ftpInfo, COMP,
    ftpDay: testDay ? _DNL[new Date(testDay.date + 'T12:00:00').getDay()] : null, planDays });

  const RD = c._noComp ? null : _raceDayNext(c, S.today);
  if (RD && RD.daysTo <= 7) {                                  // after the red ones, like every amber insight
    const at = insights.filter(x => x.level === 'r').length;
    insights.splice(at, 0, { key: 'raceday', level: 'a', route: `race:${RD.id}`,
      title: RD.daysTo === 0 ? 'Race day today' : RD.daysTo === 1 ? 'Race tomorrow' : `Race in ${RD.daysTo} days`,
      text: _clip(`${RD.name}: pacing, fuel plan and checklist are ready.`, 90) });
  }
  if (insights.length > 3) insights.length = 3;
  const f = c.ftp, R = x => Math.round(f * x);
  const L = _lthr(c), LH = x => Math.round(L * x);
  const SCORES = _scores(c, S.today, P.readiness, RS, _scPlan(P, S.today), _scNow(c, S.today), !c._noComp);
  const LAYOUT = _layout(PR.focus, PR.modules);
  if (todayCard && LAYOUT.some(m => m.id === 'fuel' && !m.visible)) todayCard.chips = todayCard.chips.filter(t => !/^Fuel:/.test(t));   // B62
  const BRIEF = c._noComp ? undefined : _brief(c, S.today, P, RS, SCORES, todayDay, todayCard);   // B14 v2: the morning notification
  return {
    version: 1, today: S.today, generated: c.generated,
    sub: c._hr ? `Heart-rate mode · threshold HR ${L} bpm (${_LTHR_SRC[c._Lm] || 'from your data'}) · max HR ${c.max_hr} · data until ${_fmtDay(c.generated)}`
               : `FTP ${Math.round(c.ftp)} W${c._ftpInfo && c._ftpInfo.label ? ` (${c._ftpInfo.source === 'manual' ? c._ftpInfo.label : `confidence ${c._ftpInfo.label}`})` : ''} · threshold HR ${L} bpm · max HR ${c.max_hr} · data until ${_fmtDay(c.generated)}`,
    ftp: c._hr && !c.ftp ? 0 : Math.round(c.ftp), maxHr: c.max_hr,
    ftpInfo: c._ftpInfo ? { ...c._ftpInfo, testSuggested: !!P.ftpTest, testReason: P.ftpTest ? c._ftpInfo.note : null } : undefined,
    mode: c._hr ? 'hr' : 'power', lthr: L, lthrMethod: c._Lm || null,
    lthrAuto: PR.autoL, lthrAutoMethod: PR.autoM,
    lthrSource: _LTHR_SRC[c._Lm] || null, modePref: PR.pref, modeNote,
    todayCard, insights, raceDay: RD, kpis, plan, week, strength: _spOut(_feedback(c)), season: SEA ? SEA.season : undefined, weeks: weekRows, chart, activityWeeks: actWeeks,
    compliance: COMP.sessions.length ? { days: COMP.days, sessions: COMP.sessions.map(_compOut),
                                         keyTotal: COMP.sessions.filter(r => r.key).length,
                                         keyCompleted: COMP.sessions.filter(r => r.key && r.status === 'completed').length } : undefined,
    events: EV.length ? EV.filter(e => e.date >= _addDays(S.today, -14)).map(e => _evOut({ e, m: _evMode(e, EV, ctlMon) })) : undefined,
    phase: PH ? { key: PH.key, label: PH.label, weeksToRace: PH.weeksToRace, daysToRace: PH.daysToRace, ramp: PH.ramp,
                  event: _evOut({ e: PH.ev, m: { mode: 'normal' } }),
                  next: PH.next ? _evOut({ e: PH.next, m: { mode: 'normal' } }) : null,
                  short: PH.key === 'recovery' ? 'Post-race recovery' : PH.daysToRace === 0 ? 'Race day'
                       : `${PH.label} · ${PH.daysToRace < 14 ? `${PH.daysToRace} day${PH.daysToRace === 1 ? '' : 's'}` : `${PH.weeksToRace} weeks`} · ${_fmtDay(PH.ev.date)}`,
                  text: PH.key === 'recovery' ? `after ${PH.ev.name} (${_fmtDay(PH.ev.date)})`
                      : PH.daysToRace === 0 ? PH.ev.name
                      : `${PH.daysToRace < 14 ? `${PH.daysToRace} day${PH.daysToRace === 1 ? '' : 's'}` : `${PH.weeksToRace} weeks`} to ${PH.ev.name} (${_fmtDay(PH.ev.date)})` } : undefined,
    readiness: { hasData: P.readiness.hasData, level: P.readiness.level, label: P.readiness.label,
                 summary: P.readiness.summary, items: P.readiness.items,
                 confidence: P.readiness.confidence, confidenceNote: P.readiness.confidenceNote,
                 strain: P.readiness.strain, hrvMethod: P.readiness.hrvMethod,
                 score: RS.score, raw: RS.raw, band: RS.band, bandLabel: RS.bandLabel, approx: RS.approx, action: RS.action,
                 contributors: RS.contributors,
                 history: c._noComp ? undefined : _readinessHistory(c, S.today, P.readiness) },
    scores: SCORES,
    brief: BRIEF,
    glance,
    // B85: sport mode, thresholds and load per sport, run zones; what the app shows per sport
    sport: c._sport, sportOptions: SPORT_PREFS.map(k => ({ key: k, label: SPORT_LABEL[k] })),
    thresholds: { bike: { ftp: c.ftp ? Math.round(c.ftp) : null, lthr: L },
                  run: { pace: c._rt.pace, paceText: c._rt.pace ? `${_paceTxt(c._rt.pace)} /km` : null, paceMethod: c._rt.method,
                         paceSource: c._rt.method ? RUN_PACE_SRC[c._rt.method] : null, paceConfidence: c._rt.confidence, best: c._rt.source,
                         paceOverride: PR.runPace, lthr: c._rt.lthr, lthrMethod: c._rt.lthrMethod, lthrSource: RUN_LTHR_SRC[c._rt.lthrMethod] } },
    load: c._load, runZones: _runZones(c._rt),
    zoneTime: _zoneTime(c, acts, S.today),   // Fitness tab: seconds per zone over 7 / 28 / 42 days (engine 36)
    fitnessTrend: _fitnessTrend(S),          // Fitness tab hero: fitness now vs 6 weeks ago, 43-day sparkline (engine 40)
    runProgression: c._sport === 'cycling' ? undefined : RUN_FAMS.map(f => {
      const lv = c._lvlRun[f], st = RUN_LADDER[f][_runIdx(f, lv)];
      return { family: f, name: RUN_FAM_NAME[f], level: +lv.toFixed(1), step: _runLabel(f, st) };
    }),
    sportLayout: { power: c._sport !== 'running', bikeZones: c._sport !== 'running', runZones: c._sport !== 'cycling',
                   note: c._sport === 'running' ? 'Running focus: pace and heart-rate zones; the power tab is for rides only.'
                       : c._sport === 'both' ? 'Bike and run: power for rides, pace for runs, one load budget for both.' : null },
    focus: PR.focus, terms: PR.terms, layout: LAYOUT, focusOptions: _focusOptions(), rings: _rings(c, PR.focus, S.today, RS, glance, SCORES),
    commuteCount: acts.filter(a => a.kind === 'commute').length,
    trends: TRM,
    power: _powerSummary(c, S.today),   // B77: only when c.power (power.json) is attached
    progression: _progOut(c._prog, grvOn),
    durability: c._durab ? _durOut(c._durab) : undefined,   // B78: only when coach.json carries durab (or c.power)     // B76: level, trend and next step per family (grv, B78: with a gravel focus or history)
    zones: c._hr ? {
      power: f ? [['Z1', `< ${R(.55)}`], ['Z2', `${R(.55)}–${R(.75)}`], ['Z3', `${R(.75)}–${R(.90)}`], ['Z4', `${R(.90)}–${R(1.05)}`],
                  ['Z5', `${R(1.05)}–${R(1.20)}`], ['Z6', `${R(1.20)}–${R(1.50)}`], ['Z7', `> ${R(1.5)}`]] : [],
      hr: [['Z1', `< ${LH(.81)}`], ['Z2', `${LH(.81)}–${LH(.89)}`], ['Z3', `${LH(.89)}–${LH(.95)}`], ['Z4', `${LH(.95)}–${L}`], ['Z5', `> ${L}`]],
    } : {
      power: [['Z1', `< ${R(.55)}`], ['Z2', `${R(.55)}–${R(.75)}`], ['Z3', `${R(.75)}–${R(.90)}`], ['Z4', `${R(.90)}–${R(1.05)}`],
              ['Z5', `${R(1.05)}–${R(1.20)}`], ['Z6', `${R(1.20)}–${R(1.50)}`], ['Z7', `> ${R(1.5)}`]],
      hr: [['Z1', `< ${LH(.81)}`], ['Z2', `${LH(.81)}–${LH(.89)}`], ['Z3', `${LH(.89)}–${LH(.95)}`], ['Z4', `${LH(.95)}–${L}`], ['Z5', `> ${L}`]],
    },
  };
}

// ── Health trends (B45) ───────────────────────────────────────────────────────
// Slow changes the daily readiness cannot see: for HRV, resting HR, sleep, weight and VO2max compare the
// 7-day mean with the 28-day mean and the 28-day mean with the 90-day mean (windows end today and are nested),
// plus the same 28 days one year ago when there is data. HRV is handled on ln scale like the readiness.
// Significance (ignores single-day noise): a change counts only when it is at least the largest of
//   - the smallest worthwhile change, 0.5 x the personal day-to-day SD,
//   - 2.5 x the standard error of the difference of the two means (more days = smaller error),
//   - a small absolute floor per metric (3% HRV, 1 bpm, 0.25 h, 0.3 kg, 0.5 ml/kg/min).
// Day-to-day SD = max(SD of consecutive-day differences / sqrt 2, 0.75 x SD of the 90 days) and every daily
// value is clipped to mean ± 3 SD first, so one odd day cannot move a 7-day mean over the line.
// Early warning: two or more of HRV, resting HR and sleep drifting the wrong way together. The plan only
// reacts conservatively (a build week becomes a maintain week, with a visible note) and never stronger.
const _TR = [
  { key: 'hrv',    field: 'hrv',    label: 'HRV',        unit: 'ms',        dec: 0, log: true, bad: 'down', floor: 0.03, min: [4, 14, 40], fresh: 10, chart: 'hrv' },
  { key: 'rhr',    field: 'rhr',    label: 'Resting HR', unit: 'bpm',       dec: 0, bad: 'up',   floor: 1,    min: [4, 14, 40], fresh: 10, chart: 'rhr' },
  { key: 'sleep',  field: 'sleep',  label: 'Sleep',      unit: 'h',         dec: 1, dur: true, bad: 'down', floor: 0.25, min: [4, 14, 40], fresh: 10, chart: 'sleep' },
  { key: 'weight', field: 'weight', label: 'Weight',     unit: 'kg',        dec: 1, bad: null,   floor: 0.3,  min: [2, 6, 15],  fresh: 30, chart: null },
  { key: 'vo2',    field: 'vo2',    label: 'VO2max',     unit: 'ml/kg/min', dec: 1, bad: 'down', floor: 0.5,  min: [1, 3, 8],   fresh: 60, chart: 'vo2' },
];
const _TR_MARKERS = ['hrv', 'rhr', 'sleep'];
function _trWin(v, from, to) {                         // v[i] = value i days ago (or null); days from … to inclusive
  let n = 0, s = 0;
  for (let i = from; i <= to; i++) if (v[i] != null) { n++; s += v[i]; }
  return { n, mean: n ? s / n : null };
}
function _trSd(v, from, to) {
  const x = []; for (let i = from; i <= to; i++) if (v[i] != null) x.push(v[i]);
  return x.length > 1 ? _sd(x) : 0;
}
function _trCmp(a, b, sd, floor, nested) {             // a, b: {n, mean}; a is inside b when nested
  if (!a.n || !b.n) return null;
  const d = a.mean - b.mean;
  const se = sd * Math.sqrt(nested ? Math.max(1 / a.n - 1 / b.n, 1e-6) : 1 / a.n + 1 / b.n);
  const thr = Math.max(floor, 0.5 * sd, 2.5 * se);
  return { d, thr, dir: Math.abs(d) >= thr ? (d > 0 ? 'up' : 'down') : 'flat' };
}
const _TR_MEAN = {
  hrv:    { down: 'A lower HRV over weeks often means built-up fatigue or stress: keep easy days easy.',
            up: 'A rising HRV often goes with good recovery and adaptation to training.' },
  rhr:    { up: 'A higher resting heart rate over weeks often means fatigue, stress or heat: keep easy days easy.',
            down: 'A falling resting heart rate often goes with better fitness or good recovery.' },
  sleep:  { down: 'Less sleep makes hard sessions harder to recover from. Aim for 7 h 30 before key days.',
            up: 'More sleep supports recovery and adaptation.' },
  weight: { up: 'Weight also moves your power-to-weight and the cycling VO2max estimate.',
            down: 'Weight also moves your power-to-weight and the cycling VO2max estimate.' },
  vo2:    { down: 'VO2max estimates move slowly and depend on the workouts they are based on: watch the trend over months, not single values.',
            up: 'A rising VO2max estimate fits with your fitness building.' },
};
function _trOne(c, day, M) {
  const H = _healthIndex(c);
  const raw = [];
  for (let i = 0; i < 392; i++) {
    const h = H[_addDays(day, -i)], x = h ? h[M.field] : null;
    raw.push(x != null && x > 0 && isFinite(x) ? (M.log ? Math.log(x) : +x) : null);
  }
  if (!raw.some(x => x != null)) return null;            // never measured: no card at all
  const out = { key: M.key, label: M.label, unit: M.unit, dec: M.dec, chart: M.chart, status: 'insufficient', dir: null, level: 'n',
                value: null, valueText: null, changeText: null, short: null, long: null, band: null, lastYear: null,
                spark: [], text: '', yearText: null, drift: false };
  const D = x => M.log ? Math.exp(x) : x;
  const R = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
  const nm = M.key === 'hrv' || M.key === 'vo2' ? M.label : M.key === 'rhr' ? 'resting HR' : M.label.toLowerCase();   // name inside a sentence
  const lastSeen = raw.findIndex(x => x != null);
  const w28 = _trWin(raw, 0, 27), w90 = _trWin(raw, 0, 89);
  if (lastSeen > M.fresh) {
    out.status = 'stale';
    out.text = `No recent ${nm} readings (the last one is from ${_fmtDay(_addDays(day, -lastSeen))}).`;
    return out;
  }
  if (w28.n < M.min[1] || w90.n < M.min[2]) {
    out.text = `Not enough data yet: ${M.key === 'hrv' ? 'an' : 'a'} ${nm} trend needs ${M.min[2] >= 30 ? 'about 3 weeks' : 'a few weeks'} of readings.`;
    return out;
  }
  // clip single odd days (mean ± 3 SD of the 90 days), then take every window on the clipped values
  const sdT = _trSd(raw, 0, 89);
  const v = sdT > 0 ? raw.map(x => x == null ? null : Math.max(w90.mean - 3 * sdT, Math.min(w90.mean + 3 * sdT, x))) : raw;
  const a7 = _trWin(v, 0, 6), a28 = _trWin(v, 0, 27), a90 = _trWin(v, 0, 89);
  const dd = []; for (let i = 0; i < 89; i++) if (v[i] != null && v[i + 1] != null) dd.push(v[i] - v[i + 1]);
  const sd = Math.max(dd.length >= 10 ? _sd(dd) / Math.SQRT2 : 0, 0.75 * _trSd(v, 0, 89));
  const sh = a7.n >= M.min[0] ? _trCmp(a7, a28, sd, M.floor, true) : null;
  const lg = _trCmp(a28, a90, sd, M.floor, true);
  const pct = (cmp, b) => R(M.log ? (Math.exp(cmp.d) - 1) * 100 : (D(b.mean) ? cmp.d / D(b.mean) * 100 : 0), 1);
  const pack = (cmp, a, b) => cmp && { a: R(D(a.mean), M.dec + 1), b: R(D(b.mean), M.dec + 1), dir: cmp.dir,
                                       delta: R(D(a.mean) - D(b.mean), M.dec + 1), pct: pct(cmp, b) };
  out.short = pack(sh, a7, a28); out.long = pack(lg, a28, a90);
  // personal baseline band: the 3 months before this week, mean ± 0.5 SD (the readiness' normal range)
  const bw = _trWin(v, 7, 89);
  if (bw.n >= M.min[1]) {
    const bs = _trSd(v, 7, 89) * 0.5;
    out.band = { lo: R(D(bw.mean - bs), M.dec + 1), hi: R(D(bw.mean + bs), M.dec + 1), mid: R(D(bw.mean), M.dec + 1) };
  }
  // the same 28 days one year ago
  const ly = _trWin(v, 364, 391);
  if (ly.n >= M.min[1]) {
    const cmp = _trCmp(a28, ly, sd, M.floor, false);
    out.lastYear = { value: R(D(ly.mean), M.dec + 1), delta: R(D(a28.mean) - D(ly.mean), M.dec + 1), pct: pct(cmp, ly), dir: cmp.dir };
  }
  // 7-day rolling mean for the sparkline (last 90 days, oldest first)
  for (let i = 89; i >= 0; i--) { const w = _trWin(v, i, i + 6); out.spark.push(w.n >= 2 ? R(D(w.mean), M.dec + 1) : null); }
  out.status = 'ok';
  out.value = R(D(a7.n >= M.min[0] ? a7.mean : a28.mean), M.dec + 1);
  const fv = x => M.dur ? _slH(x) : `${x.toFixed(M.dec)} ${M.unit}`, fr = (lo, hi) => M.dur ? `${_slH(lo)}–${_slH(hi)}` : `${lo.toFixed(M.dec)}–${hi.toFixed(M.dec)} ${M.unit}`;
  const fa = x => M.dur ? _slH(Math.abs(x)) : `${Math.abs(x).toFixed(M.dec)} ${M.unit}`;   // unsigned amount
  out.valueText = fv(out.value);
  if (out.band) out.usualText = fr(out.band.lo, out.band.hi);   // B92: "52–64 ms", "6 h 50–7 h 40"
  // direction: this week vs 4 weeks first, otherwise 4 weeks vs 3 months
  const prim = out.short && out.short.dir !== 'flat' ? 'short' : out.long && out.long.dir !== 'flat' ? 'long' : null;
  const P = prim && out[prim];
  const good = M.bad === 'up' ? 'down' : M.bad === 'down' ? 'up' : null;
  out.dir = P ? P.dir : 'flat';
  out.level = !P || !M.bad ? 'n' : P.dir === good ? 'g' : 'a';
  // wrong-way drift: a significant move the bad way in either window and none the good way in the other
  const both = [out.short, out.long].filter(Boolean);
  out.drift = !!M.bad && both.some(x => x.dir === M.bad) && !both.some(x => x.dir === good);
  const amount = P && (M.log ? `${Math.abs(P.pct).toFixed(0)}%` : fa(P.delta));
  out.changeText = P ? (M.log ? `${_sgn(P.pct, 0)}%` : M.dur ? _slD(P.delta) : `${_sgn(P.delta, M.dec)} ${M.unit}`) : 'steady';
  out._amount = amount; out._prim = prim;
  if (P) {
    const vs = prim === 'long' ? 'over the last 4 weeks than in the 3 months before' : 'this week than in the last 4 weeks';
    out.text = `${M.label} is ${amount} ${P.dir === 'up' ? 'higher' : 'lower'} ${vs} (${out.valueText}). ${_TR_MEAN[M.key][P.dir]}`
             + (prim === 'short' && out.long && out.long.dir !== 'flat' && out.long.dir !== P.dir ? ' This reverses the longer trend.' : '');
  } else if (out.band) {
    const inside = out.value >= out.band.lo && out.value <= out.band.hi;
    out.text = `${M.label} is steady at ${out.valueText}` + (inside ? `, inside your usual range of ${out.usualText}.`
      : `, a little ${out.value > out.band.hi ? 'above' : 'below'} your usual range of ${out.usualText}, but not a clear change yet.`);
  } else out.text = `${M.label} is steady at ${out.valueText}.`;
  if (out.lastYear) {
    const y = out.lastYear, ya = M.log ? `${Math.abs(y.pct).toFixed(0)}%` : fa(y.delta);
    out.yearText = y.dir === 'flat' ? `About the same as a year ago (${fv(y.value)}).`
      : `${ya} ${y.dir === 'up' ? 'higher' : 'lower'} than the same weeks a year ago (${fv(y.value)}).`;
  }
  return out;
}
function _trends(c, day) {
  const metrics = _TR.map(M => _trOne(c, day, M)).filter(Boolean);
  const ok = metrics.filter(m => m.status === 'ok');
  const drifters = ok.filter(m => _TR_MARKERS.includes(m.key) && m.drift);
  let warning = null;
  if (drifters.length >= 2) {
    const M = k => _TR.find(x => x.key === k);
    const part = (m, i) => {
      const crept = m._prim === 'long', up = M(m.key).bad === 'up';
      const name = i === 0 || m.key === 'hrv' ? m.label : m.key === 'rhr' ? 'resting HR' : m.label.toLowerCase();
      return `${name} ${crept ? (up ? 'has crept up' : 'has crept down') : (up ? 'is up' : 'is down')} ${m._amount}`;
    };
    const parts = drifters.map(part);
    const head = parts.length === 2 ? `${parts[0]} while ${parts[1]}` : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
    warning = { level: 'a', keys: drifters.map(m => m.key),
      text: `${head}: often a sign of built-up fatigue, stress or getting sick. The plan holds back harder weeks until this settles.` };
  }
  metrics.forEach(m => { delete m._amount; delete m._prim; });
  const single = ok.find(m => _TR_MARKERS.includes(m.key) && m.drift);
  const summary = !ok.length ? 'Trends need about three weeks of Apple Health data.'
    : warning ? `${drifters.map((m, i) => i === 0 || m.key === 'hrv' ? m.label : m.key === 'rhr' ? 'resting HR' : m.label.toLowerCase()).join(', ').replace(/, ([^,]*)$/, ' and $1')} are ${drifters.length === 2 ? 'both' : 'all'} moving the wrong way.`
    : single ? `${single.label} is moving the wrong way; the others are steady. Nothing to change yet.`
    : 'HRV, resting HR and sleep are steady. Nothing to change.';
  return { asOf: day, hasData: ok.length > 0, level: warning ? 'a' : ok.length ? 'g' : 'n', summary, warning, metrics };
}

// ── Workout export (B06): the planned session as structured workout files ────────
// One implementation for web and iOS (the app runs this file in JavaScriptCore). _wkPlan maps the engine's
// session (code, minutes, struct with reps / durations / target range) to steps; _wkFit, _wkZwo and _wkMrc
// write them as a FIT workout (Garmin, Wahoo, Hammerhead, ...), a Zwift .zwo and a .mrc (ERG, % of FTP).
// opts: { ftp, mode: 'power' | 'hr', lthr, date: 'YYYY-MM-DD', reduced }. Power targets are fractions of FTP in the
// plan and absolute watts in the FIT file; heart-rate targets are fractions of threshold HR (bpm in the FIT file).
// A step is { name, sec, int, pw: [lo, hi] | null, hr: [lo, hi] (fractions of LTHR) | null, p?, open?, note?, ramp? };
// a block is { repeat: n, steps: [step, …] }.
const _WK_INT = { active: 0, rest: 1, warmup: 2, cooldown: 3, recovery: 4, interval: 5 };
function _wkUseHr(o) { return o.mode === 'hr' || !(o.ftp > 0); }
// B85 runs: targets are fractions of threshold speed (pw) and of run LTHR (hr); the FIT file gets a speed range in m/s
// from the threshold pace in the session (struct.tp), or heart rate without a pace. No .zwo / .mrc for runs.
function _wkPlanRun(s, o) {
  const minutes = Math.round((s && s.minutes) || (s && s.dur) || 0);
  if (minutes <= 0) return null;
  const k = s.struct || null, red = !!(o.reduced || s.reduced), code = s.code;
  const step = (name, sec, int, pw, hr, x) => ({ name, sec: Math.round(sec), int, pw, hr, ...(x || {}) });
  const EZ = [[0.78, 0.88], [0.85, 0.89]];
  const easy = (name, m) => step(name, m * 60, 'active', EZ[0], EZ[1]);
  const jog = (sec, name) => step(name || 'Jog', sec, 'recovery', [0.65, 0.80], [0.70, 0.85]);
  const items = [];
  if (k && RUN_KEYC.includes(code)) {
    // heart-rate band of a pace fraction (none for VO2max and faster: heart rate lags), the names of the parts of a rep (B91)
    const hrf = p => p >= 1.02 ? null : p >= 0.96 ? [0.95, 1.00] : p >= 0.895 ? [0.90, 0.94] : p >= 0.85 ? [0.86, 0.90] : [0.80, 0.86];
    const PN = { rou: ['Over', 'Under'], ralt: ['Threshold', 'Marathon pace'], rmp: ['Marathon pace', 'Tempo'], rflt: ['Fast', 'Float'], rfart: ['Tempo', 'Pickup'],
                 rprog: ['Steady', 'Threshold'], rtprog: ['Tempo', 'Tempo +'], rtthr: ['Tempo', 'Threshold'], circ: ['Hill', 'Steady loop'] };
    const pt = (name, sec, p, x) => step(name, sec, 'active', [+(p - 0.02).toFixed(3), +(p + 0.02).toFixed(3)], hrf(p), x);
    const hill = (b, sec) => step(b.onS <= 20 ? 'Hill sprint' : 'Hill', sec, 'active', null, null, { open: true, lvl: b.p, note: b.onS <= 20 ? 'Sprint uphill (RPE 9)' : 'Hard uphill (RPE 8)' });
    const parts = b => {                                  // one rep of a block
      const u = b.sub;
      if (!u) return [b.hill ? hill(b, b.onS) : step(b.p >= 1.12 && b.onS <= 30 ? 'Stride' : 'Work', b.onS, 'active', [b.lo, b.hi], hrf(b.p), b.m ? { note: `${b.m} m` } : {})];
      if (u.kind === '3030' || u.kind === '6060') return [step('Fast', u.aS, 'interval', [b.lo, b.hi], null, { note: 'Fast and relaxed (RPE 8)' }), jog(u.bS)];
      const [na, nb] = PN[u.kind] || ['Work', 'Work'];
      return [u.kind === 'circ' ? hill({ ...b, onS: u.aS, p: u.aP }, u.aS) : pt(na, u.aS, u.aP), pt(nb, u.bS, u.bP)];
    };
    items.push(step('Warm-up', k.wu * 60, 'warmup', [0.70, 0.85], [0.75, 0.85]));
    const B = k.blocks || [k], all1 = B.length > 1 && B.every(b => b.reps === 1);
    const BB = red && all1 ? B.slice(0, Math.max(2, Math.ceil(B.length * 2 / 3))) : B;     // a pyramid or descending set loses its last third
    BB.forEach((b, j) => {
      // amber: two thirds of the reps; a single continuous block (or one progression) two thirds of its length
      const n = red && !all1 ? Math.max(1, Math.round(b.reps * 2 / 3)) : b.reps, one = red && !all1 && b.reps === 1 && !(b.sub && b.sub.n > 1);
      const P = parts(b).map(x => one ? { ...x, sec: Math.max(60, Math.round(x.sec * 2 / 3 / 30) * 30) } : x);
      const rec = jog(b.offS, b.hill ? (b.onS <= 20 ? 'Walk down' : 'Jog down') : 'Jog');
      if (b.sub && b.sub.n > 1) {                          // sets: each set a repeat of its parts, jog between sets
        for (let i = n; i > 0; i--) { items.push({ repeat: b.sub.n, steps: P }); if (b.offS > 0 && (i > 1 || j < BB.length - 1)) items.push(jog(b.offS)); }
      } else { const U = b.offS > 0 ? [...P, rec] : P; if (n > 1) items.push({ repeat: n, steps: U }); else items.push(...U); }
      if (j < BB.length - 1 && k.gapS > 0) items.push(jog(k.gapS, 'Easy jog'));
    });
    const used = items.reduce((a, it) => a + (it.repeat ? it.repeat * it.steps.reduce((x, t) => x + t.sec, 0) : it.sec), 0);
    const cd = !red && minutes * 60 - used >= 120 ? minutes * 60 - used : k.cd * 60;
    items.push(step('Cool-down', cd, 'cooldown', [0.65, 0.80], [0.70, 0.85]));
  } else if (code === 'RECR') items.push(step('Recovery run', minutes * 60, 'recovery', [0.65, 0.78], [0.70, 0.85]));
  else if (code === 'ENDR') items.push(easy('Easy run', minutes));
  else if (code === 'LONGR') {
    const lt = s.late;
    items.push(easy('Long run', Math.max(10, minutes - (lt ? lt.on : 0))));
    if (lt) items.push(step(lt.kind === 'fast' ? 'Fast finish' : 'Progression', lt.on * 60, 'active', [lt.lo, lt.hi], [0.90, 0.94]));
  } else if (code === 'OPENR' || code === 'PRER') {
    const n = code === 'OPENR' ? 6 : 4;
    items.push(easy('Easy run', Math.max(5, minutes - n * 80 / 60)), { repeat: n, steps: [step('Stride', 20, 'interval', null, null, { open: true, note: 'Quick and relaxed' }), jog(60)] });
  } else return null;
  const nm = [s.name, o.date].filter(Boolean).join(' ');
  const sec = items.reduce((a, it) => a + (it.repeat ? it.repeat * it.steps.reduce((x, t) => x + t.sec, 0) : it.sec), 0);
  return { name: nm, desc: (s.desc || '') + (red ? ' (main set reduced for readiness)' : ''), items, seconds: sec, test: false,
           run: true, tp: (k && k.tp) || (s.targets && s.targets.pace ? Math.round((s.targets.pace.lo * 0.88 + s.targets.pace.hi * 0.78) / 2) : null) || o.runPace || null,
           lthr: (k && k.lthr) || o.runLthr || null };
}
function _wkPlan(s, o) {
  o = o || {};
  if (s && s.sport === 'run') return _wkPlanRun(s, o);
  const minutes = Math.round((s && s.minutes) || 0);
  if (!s || minutes <= 0 || s.code === 'REST') return null;
  const L = o.lthr > 0 ? Math.round(o.lthr) : 0;
  const red = !!(o.reduced || s.reduced);
  const step = (name, sec, int, pw, hr, x) => ({ name, sec: Math.round(sec), int, pw, hr, ...(x || {}) });
  const WU = [[0.50, 0.75], [0.55, 0.89]], CD = [[0.45, 0.70], [0.50, 0.81]], Z2 = [[0.62, 0.75], [0.81, 0.89]];
  const warm = m => step('Warm-up', m * 60, 'warmup', WU[0], WU[1], { ramp: true });
  const cool = m => step('Cool-down', m * 60, 'cooldown', CD[0], CD[1], { ramp: true });
  const easy = (m, p) => step('Easy', m * 60, 'recovery', [p - 0.05, p + 0.05], [0.50, 0.81], { p });
  const reps = n => red ? Math.max(1, Math.round(n * 2 / 3)) : n;
  const items = [];
  const k = s.struct, code = s.code;
  if (k && ['VO2', 'THR', 'SST', 'AN', 'GRV'].includes(code)) {
    const test = !!s.test;
    // B82: an outdoor session's work steps get the wider range of its text (the FIT file shows it as a target range)
    const wv = s.venue === 'outdoor' && !s.test ? VENUE.wide : 0;
    const lo = +((k.lo != null ? k.lo : k.p * 0.97) - wv).toFixed(3), hi = +((k.hi != null ? k.hi : k.p * 1.03) + wv).toFixed(3);
    const u0 = k.sub;
    const hrf = code === 'GRV' ? (u0 && u0.kind === '3030' ? null : [0.89, 0.95]) : { THR: [0.95, 1.00], SST: [0.90, 0.95], VO2: null, AN: null }[code];
    // B78: cadence target (rpm) on the work steps; FIT and .zwo carry it, .mrc has no field for it
    const cad = Array.isArray(k.cad) && k.cad.length === 2 ? { cad: [k.cad[0], k.cad[1]] } : {};
    const note = test ? 'Start near target, pace evenly, empty the tank in the last 5 min'
               : code === 'VO2' && u0 && FMT_SHORTSHORT.includes(u0.kind) ? 'Hard (RPE 8-9), go by feel'
               : code === 'VO2' ? (L ? `RPE 8-9; HR above ${L} bpm by the end of each rep` : 'Hard (RPE 8-9)')
               : code === 'AN' ? 'Very hard (RPE 9), go by feel'
               : cad.cad ? `Low cadence ${cad.cad[0]}-${cad.cad[1]} rpm, seated`
               : code === 'GRV' && u0 && u0.kind === '3030' ? 'Hard surge (RPE 8)' : '';
    const r = (x, d) => [+(x - d).toFixed(3), +(x + d).toFixed(3)];
    items.push(warm(k.wu));
    // one uniform or mixed set (the whole main set, or one block of a mixed format); n = its reps
    const set = (x, n) => {
      const onS = x.onS || x.on * 60, offS = x.offS != null ? x.offS : x.off * 60;       // seconds (B76), else minutes
      const xlo = x === k ? lo : +(x.lo - wv).toFixed(3), xhi = x === k ? hi : +(x.hi + wv).toFixed(3);
      const work = step(test ? 'FTP test' : 'Work', onS, 'active', test ? [x.p, x.p] : [xlo, xhi], test ? null : hrf,
                        { p: x.p, open: test, note, ...cad });
      const rec = easy(offS / 60, code === 'VO2' || code === 'AN' ? 0.50 : 0.55);
      const u = x.sub;
      if (u && !test) {
        // B76: every rep is u.n × (a, b): 30/15s, over-unders, sweet spot with bursts; one repeat block per rep
        const bl = ['burst', 'sprint', 'tsurge', 'surge'].includes(u.kind);    // steady part + short hard part (B78: sprint, tsurge)
        const A = bl ? step(u.kind === 'tsurge' ? 'Tempo' : u.kind === 'surge' ? 'Threshold' : 'Sweet spot', u.aS, 'active', [xlo, xhi], hrf, { p: u.aP })
                : u.kind === 'hs' ? step('Hard start', u.aS, 'interval', r(u.aP, 0.05), null, { p: u.aP, note: 'Hard start, then settle' })
                : u.kind === 'prog' ? step('Sweet spot', u.aS, 'active', r(u.aP, 0.02), hrf, { p: u.aP })
                : u.kind === 'kick' ? step('Work', u.aS, 'active', [xlo, xhi], hrf, { p: u.aP, note })
                : u.kind === 'cc' ? step('Under', u.aS, 'active', r(u.aP, 0.02), hrf, { p: u.aP })
                : u.kind === 'sstu' || u.kind === 'ttt' ? step('Tempo', u.aS, 'active', r(u.aP, 0.02), hrf, { p: u.aP })
                : u.kind === 'sstt' ? step('Sweet spot', u.aS, 'active', r(u.aP, 0.02), hrf, { p: u.aP })
                : step(u.kind === 'ou' ? 'Under' : 'On', u.aS, u.kind === 'ou' ? 'active' : 'interval', r(u.aP, u.kind === 'ou' ? 0.02 : 0.05), hrf, { p: u.aP, note });
        const B = u.kind === 'sprint' ? step('Sprint', u.bS, 'interval', r(u.bP, 0.10), null, { p: u.bP, note: 'Sprint, then settle' })
                : u.kind === 'tsurge' || u.kind === 'surge' ? step('Surge', u.bS, 'interval', r(u.bP, 0.05), null, { p: u.bP, note: 'Surge, then settle' })
                : u.kind === 'burst' ? step('Burst', u.bS, 'interval', r(u.bP, 0.07), null, { p: u.bP, note: 'Hard burst, then settle' })
                : u.kind === 'ou' ? step('Over', u.bS, 'active', r(u.bP, 0.02), hrf, { p: u.bP })
                : u.kind === 'hs' ? step('Settle', u.bS, 'active', r(u.bP, 0.03), hrf, { p: u.bP, note })
                : u.kind === 'prog' ? step('Build', u.bS, 'active', r(u.bP, 0.02), hrf, { p: u.bP })
                : u.kind === 'kick' ? step('Kick', u.bS, 'interval', r(u.bP, 0.05), null, { p: u.bP, note: 'Kick to the line' })
                : u.kind === 'cc' ? step('Over', u.bS, 'active', r(u.bP, 0.02), hrf, { p: u.bP })
                : u.kind === 'sstu' ? step('Sweet spot', u.bS, 'active', r(u.bP, 0.02), hrf, { p: u.bP })
                : u.kind === 'ttt' || u.kind === 'sstt' ? step('Threshold', u.bS, 'active', r(u.bP, 0.02), hrf, { p: u.bP })
                : step('Off', u.bS, 'recovery', r(u.bP, 0.05), [0.50, 0.81], { p: u.bP });
        for (let i = n; i > 0; i--) { items.push(u.n > 1 ? { repeat: u.n, steps: [A, B] } : A, ...(u.n > 1 ? [] : [B])); if (offS > 0) items.push(rec); }
      } else if (offS > 0) { if (n > 1) items.push({ repeat: n, steps: [work, rec] }); else items.push(work, rec); }
      else items.push(work);
    };
    if (k.blocks && !test) {
      // session formats: the blocks in order with the easy gap between them; reduced: a pyramid or descending set keeps
      // its first two thirds of blocks, other sets lose a third of their reps
      const one = k.blocks.every(b => b.reps === 1), B = one && red ? k.blocks.slice(0, Math.max(1, Math.round(k.blocks.length * 2 / 3))) : k.blocks;
      B.forEach((b, j) => { set(b, one ? 1 : reps(b.reps)); if (j < B.length - 1 && k.gapS > 0) items.push(easy(k.gapS / 60, 0.50)); });
    } else set(k, reps(k.reps));
    items.push(cool(k.cd));
  } else if (code === 'REC') {
    items.push(step('Recovery spin', minutes * 60, 'recovery', [0.40, 0.55], [0.50, 0.81], { p: 0.50 }));
  } else if (code === 'END' || code === 'LONG') {
    // B76: a long ride's late efforts (s.late) come at the end, before the cool-down
    const lt = code === 'LONG' && s.late && s.late.reps > 0 ? s.late : null, lateMin = lt ? lt.reps * (lt.on + lt.off) : 0;
    items.push(warm(5), step(code === 'LONG' ? 'Long endurance' : 'Endurance', Math.max(10, minutes - 10 - lateMin) * 60, 'active', Z2[0], Z2[1], { p: 0.68 }));
    if (lt) items.push({ repeat: lt.reps, steps: [step(lt.kind === 'tempo' ? 'Tempo' : 'Sweet spot', lt.on * 60, 'active', [lt.lo, lt.hi],
                                                       lt.kind === 'tempo' ? [0.89, 0.95] : [0.90, 0.95], { p: lt.p }),
                                                  step('Endurance', lt.off * 60, 'active', Z2[0], Z2[1], { p: 0.68 })] });
    items.push(cool(5));
  } else if (code === 'OPEN' || code === 'PRE') {
    const z2 = m => step('Endurance', Math.round(m * 60), 'active', Z2[0], Z2[1], { p: 0.68 });
    let rest = minutes;
    const push = (sec) => { rest -= sec / 60; };
    items.push(warm(10)); push(600);
    if (code === 'OPEN') {
      items.push(z2(15)); push(900);
      items.push({ repeat: 3, steps: [step('Opener', 60, 'interval', [1.10, 1.20], null, { p: 1.15, open: true, note: 'Hard (RPE 8), go by feel' }), easy(3, 0.55)] }); push(720);
    } else {
      items.push({ repeat: 4, steps: [step('Build', 60, 'interval', [1.00, 1.15], null, { p: 1.08, open: true, note: 'Build to race effort (RPE 7-8)' }), easy(2, 0.55)] }); push(720);
      items.push({ repeat: 2, steps: [step('Sprint', 10, 'interval', [1.50, 2.00], null, { p: 1.50, open: true, note: 'Sprint, 10 s' }), easy(2, 0.55)] }); push(260);
    }
    push(300);
    if (rest >= 1) items.push(z2(rest));
    items.push(cool(5));
  } else return null;
  const nm = [s.name, o.date].filter(Boolean).join(' ');
  const sec = items.reduce((a, it) => a + (it.repeat ? it.repeat * it.steps.reduce((x, t) => x + t.sec, 0) : it.sec), 0);
  return { name: nm, desc: (s.desc || '') + (red ? ' (main set reduced for readiness)' : ''), items, seconds: sec, test: !!s.test };
}
// Workout profile (session detail view): the same steps as the files, flattened to timed blocks for the profile chart.
// CoachEngine.workout.profile(session, opts) -> null | { name, minutes, seconds, sport: 'bike' | 'run', basis: 'power' | 'hr' | 'pace',
//   segs: [{ name, int, start, min, sec, lvl, lo, hi, zi, w, bpm, pace, note, open, ramp, sport }] }.
// lvl / lo / hi are fractions of FTP (runs: of threshold speed) and decide bar height and zone colour (zi 0-6 = Z1-Z7, as
// ZONE_COLORS); w = watts [lo, hi], bpm = heart rate [lo, hi], pace = sec/km [fast, slow] (runs), each only where known.
// A brick adds its run as the last block. Pure; the web layer and the iOS app only draw it.
function _wkZi(f) { return f < 0.55 ? 0 : f < 0.75 ? 1 : f < 0.90 ? 2 : f < 1.05 ? 3 : f < 1.20 ? 4 : f < 1.50 ? 5 : 6; }
function _wkProfile(s, o) {
  o = o || {};
  const br = s && s.brick && s.sport !== 'run' && s.brick.run > 0 ? s.brick : null;
  const plan = _wkPlan(br ? { ...s, minutes: s.minutes - br.run, brick: null } : s, o);
  if (!plan) return s && s.race ? _wkRaceProfile(s, o) : null;
  const run = !!plan.run, ftp = o.ftp > 0 ? o.ftp : 0, L = run ? Math.round(plan.lthr || 0) : o.lthr > 0 ? Math.round(o.lthr) : 0;
  const segs = []; let at = 0;
  const add = (st, extra) => {
    const mid = st.pw ? (st.pw[0] + st.pw[1]) / 2 : st.lvl != null ? st.lvl : st.int === 'interval' || st.open ? 1.10 : 0.80;   // B91: hill steps carry an effort level
    const lo = st.pw ? st.pw[0] : null, hi = st.pw ? st.pw[1] : null;
    const g = { name: st.name, int: st.int, start: +(at / 60).toFixed(3), min: +(st.sec / 60).toFixed(3), sec: st.sec, lvl: +mid.toFixed(3),
                lo, hi, zi: _wkZi(mid), w: !run && ftp && st.pw ? [Math.round(ftp * lo), Math.round(ftp * hi)] : null,
                bpm: L && st.hr ? [Math.round(L * st.hr[0]), Math.round(L * st.hr[1])] : null,
                pace: run && plan.tp > 0 && st.pw ? [Math.round(plan.tp / hi), Math.round(plan.tp / lo)] : null,
                note: st.note || null, open: !!st.open, ramp: !!st.ramp, sport: run ? 'run' : 'bike', ...(extra || {}) };
    segs.push(g); at += st.sec;
  };
  _wkFlat(plan).forEach(st => add(st));
  if (br) {
    const sec = br.run * 60, p = br.pace;
    segs.push({ name: 'Brick run', int: 'active', start: +(at / 60).toFixed(3), min: br.run, sec, lvl: 0.80, lo: 0.78, hi: 0.88, zi: 2, w: null, bpm: null,
                pace: p ? [p.lo, p.hi] : null, note: null, open: false, ramp: false, sport: 'run' });
    at += sec;
  }
  const basis = run ? (o.mode !== 'hr' && plan.tp > 0 ? 'pace' : 'hr') : (o.mode === 'hr' || !ftp ? 'hr' : 'power');
  return { name: plan.name, minutes: +(at / 60).toFixed(2), seconds: at, sport: run ? 'run' : 'bike', basis, segs };
}
// A race day (no workout file): one block at the race intensity (IF from the session's load), so the Plan tab's race days open too.
function _wkRaceProfile(s, o) {
  const minutes = Math.round(s.minutes || 0), h = minutes / 60;
  if (minutes <= 0 || !(s.tss > 0)) return null;
  const f = +Math.min(1.3, Math.sqrt(s.tss / h / 100)).toFixed(2), run = s.sport === 'run', ftp = o.ftp > 0 ? o.ftp : 0;
  const hrOn = o.mode === 'hr' || !ftp;
  return { name: [s.name, o.date].filter(Boolean).join(' '), minutes, seconds: minutes * 60, sport: run ? 'run' : 'bike', basis: run || hrOn ? 'hr' : 'power',
           segs: [{ name: 'Race', int: 'active', start: 0, min: minutes, sec: minutes * 60, lvl: f, lo: f, hi: f, zi: _wkZi(f), w: !run && ftp ? [Math.round(ftp * f), Math.round(ftp * f)] : null,
                    bpm: null, pace: null, note: s.hr || null, open: false, ramp: false, sport: run ? 'run' : 'bike' }] };
}
function _wkFlat(plan) { return plan.items.flatMap(it => it.repeat ? Array.from({ length: it.repeat }, () => it.steps).flat() : [it]); }

// FIT workout file. file_id (type 5), workout, workout_step; profile numbers from the FIT SDK.
const _WK_CRC = [0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401, 0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400];
function _wkCrc(a, from, to, crc) {
  crc = crc || 0;
  for (let i = from; i < to; i++) {
    const b = a[i];
    let t = _WK_CRC[crc & 0xF]; crc = (crc >> 4) & 0x0FFF; crc = crc ^ t ^ _WK_CRC[b & 0xF];
    t = _WK_CRC[crc & 0xF]; crc = (crc >> 4) & 0x0FFF; crc = crc ^ t ^ _WK_CRC[(b >> 4) & 0xF];
  }
  return crc;
}
function _wkUtf8(str, max) {              // UTF-8 bytes, cut on a character boundary to at most `max` bytes
  const out = [];
  for (const ch of String(str)) {
    const c = ch.codePointAt(0), b = c < 0x80 ? [c] : c < 0x800 ? [0xC0 | c >> 6, 0x80 | c & 63]
      : c < 0x10000 ? [0xE0 | c >> 12, 0x80 | c >> 6 & 63, 0x80 | c & 63]
      : [0xF0 | c >> 18, 0x80 | c >> 12 & 63, 0x80 | c >> 6 & 63, 0x80 | c & 63];
    if (out.length + b.length > max) break;
    out.push(...b);
  }
  return out;
}
function _wkFit(plan, o) {
  o = o || {};
  const useHr = plan.run ? o.mode === 'hr' || !(plan.tp > 0) : _wkUseHr(o), L = plan.run ? Math.round(plan.lthr || 0) : o.lthr > 0 ? Math.round(o.lthr) : 0;
  const data = [];
  const u16 = v => [v & 255, (v >> 8) & 255];
  const u32 = v => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
  const str = (t, n) => { const b = _wkUtf8(t || '', n - 1); while (b.length < n) b.push(0); return b; };
  // definition: local type, global message number, fields [number, size, base type]
  const def = (local, gnum, fields) => data.push(0x40 | local, 0, 0, ...u16(gnum), fields.length, ...fields.flatMap(f => f));
  const U8 = 0x02, ENUM = 0x00, U16 = 0x84, U32 = 0x86, U32Z = 0x8C, STR = 0x07;
  const y = +String(o.date || '').slice(0, 4), mo = +String(o.date || '').slice(5, 7), d = +String(o.date || '').slice(8, 10);
  const created = y ? Math.floor(Date.UTC(y, mo - 1, d, 6) / 1000) - 631065600 : 1000000000 - 631065600;
  const flat = [], nodes = [];
  const target = (t) => {                       // → [type, value, low, high]
    if (plan.run && !useHr && t.pw && !t.open)   // B85: speed range in m/s × 1000 from the threshold pace
      return [0, 0, Math.round(1000 / plan.tp * t.pw[0] * 1000), Math.round(1000 / plan.tp * t.pw[1] * 1000)];
    if (!useHr && t.pw && !t.open && !plan.run) {
      const lo = Math.round(o.ftp * t.pw[0]), hi = Math.max(lo + 1, Math.round(o.ftp * t.pw[1]));
      return [4, 0, lo + 1000, hi + 1000];      // power, custom range: watts + 1000
    }
    if (useHr && t.hr && L && !t.open) return [1, 0, Math.round(L * t.hr[0]) + 100, Math.round(L * t.hr[1]) + 100];   // bpm + 100
    return [2, 0, 0xFFFFFFFF, 0xFFFFFFFF];     // open
  };
  for (const it of plan.items) {
    if (it.repeat) {
      const from = nodes.length;
      it.steps.forEach(t => nodes.push({ t }));
      nodes.push({ rep: from, n: it.repeat });
    } else nodes.push({ t: it });
  }
  def(0, 0, [[0, 1, ENUM], [1, 2, U16], [2, 2, U16], [3, 4, U32Z], [4, 4, U32], [8, 20, STR]]);
  data.push(0, 5, ...u16(255), ...u16(1), ...u32(1), ...u32(created), ...str('Health Coach', 20));
  def(1, 26, [[4, 1, ENUM], [6, 2, U16], [8, 40, STR]]);
  data.push(1, plan.run ? 1 : 2, ...u16(nodes.length), ...str(plan.name, 40));   // sport: 1 running, 2 cycling
  // B78: a plan with a cadence target adds the secondary target fields (19-22: type 3 = cadence, low / high in rpm);
  // plans without one keep the original layout byte for byte
  const hasCad = nodes.some(nd => nd.t && nd.t.cad);
  const sec2 = t => !hasCad ? [] : t && t.cad ? [3, ...u32(0), ...u32(t.cad[0]), ...u32(t.cad[1])]
                                             : [0xFF, ...u32(0xFFFFFFFF), ...u32(0xFFFFFFFF), ...u32(0xFFFFFFFF)];
  def(2, 27, [[254, 2, U16], [0, 32, STR], [1, 1, ENUM], [2, 4, U32], [3, 1, ENUM], [4, 4, U32], [5, 4, U32], [6, 4, U32], [7, 1, ENUM], [8, 64, STR],
              ...(hasCad ? [[19, 1, ENUM], [20, 4, U32], [21, 4, U32], [22, 4, U32]] : [])]);
  nodes.forEach((nd, i) => {
    if (nd.rep !== undefined) {
      data.push(2, ...u16(i), ...str('', 32), 6, ...u32(nd.rep), 2, ...u32(nd.n), ...u32(0xFFFFFFFF), ...u32(0xFFFFFFFF), 0xFF, ...str('', 64), ...sec2(null));
    } else {
      const t = nd.t, [tt, tv, lo, hi] = target(t);
      data.push(2, ...u16(i), ...str(t.name, 32), 0, ...u32(t.sec * 1000), tt, ...u32(tv), ...u32(lo), ...u32(hi),
                _WK_INT[t.int], ...str(t.note || '', 64), ...sec2(t));
    }
  });
  const head = [14, 0x20, ...u16(2132), ...u32(data.length), 0x2E, 0x46, 0x49, 0x54];
  head.push(...u16(_wkCrc(head, 0, 12)));
  const out = new Uint8Array(14 + data.length + 2);
  out.set(head, 0); out.set(data, 14);
  out.set(u16(_wkCrc(out, 0, 14 + data.length)), 14 + data.length);
  return out;
}

const _wkXml = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const _wk2 = x => (Math.round(x * 100) / 100).toFixed(2);
const _wkMid = t => t.p != null ? t.p : (t.pw[0] + t.pw[1]) / 2;
const _wkCad = t => t.cad ? ` Cadence="${Math.round((t.cad[0] + t.cad[1]) / 2)}"` : '';     // B78: .zwo cadence target (rpm)
// Zwift: power relative to the FTP set in Zwift, so no FTP is needed here (heart-rate targets do not exist in .zwo)
function _wkZwo(plan) {
  const one = t => t.int === 'warmup' ? `<Warmup Duration="${t.sec}" PowerLow="${_wk2(t.pw[0])}" PowerHigh="${_wk2(t.pw[1])}"/>`
    : t.int === 'cooldown' ? `<Cooldown Duration="${t.sec}" PowerLow="${_wk2(t.pw[1])}" PowerHigh="${_wk2(t.pw[0])}"/>`
    : t.name === 'FTP test' ? `<FreeRide Duration="${t.sec}" FlatRoad="1"/>`
    : `<SteadyState Duration="${t.sec}" Power="${_wk2(_wkMid(t))}"${_wkCad(t)}/>`;
  const lines = plan.items.flatMap(it => {
    if (!it.repeat) return [one(it)];
    if (it.steps.length === 2)
      return [`<IntervalsT Repeat="${it.repeat}" OnDuration="${it.steps[0].sec}" OffDuration="${it.steps[1].sec}" OnPower="${_wk2(_wkMid(it.steps[0]))}" OffPower="${_wk2(_wkMid(it.steps[1]))}"${_wkCad(it.steps[0])}/>`];
    return Array.from({ length: it.repeat }, () => it.steps.map(one)).flat();
  });
  return `<workout_file>\n    <author>Health Coach</author>\n    <name>${_wkXml(plan.name)}</name>\n    <description>${_wkXml(plan.desc)}</description>\n` +
    `    <sportType>bike</sportType>\n    <tags><tag name="HealthCoach"/></tags>\n    <workout>\n        ${lines.join('\n        ')}\n    </workout>\n</workout_file>\n`;
}
// .mrc: minutes and percent of FTP, one point per change (ramps for warm-up / cool-down)
function _wkMrc(plan) {
  const pts = []; let t = 0;
  const pt = (m, p) => pts.push(`${m.toFixed(2)}\t${Math.round(p * 100)}`);
  for (const s of _wkFlat(plan)) {
    const a = s.int === 'warmup' ? s.pw[0] : s.int === 'cooldown' ? s.pw[1] : _wkMid(s);
    const b = s.int === 'warmup' ? s.pw[1] : s.int === 'cooldown' ? s.pw[0] : a;
    pt(t / 60, a); t += s.sec; pt(t / 60, b);
  }
  return `[COURSE HEADER]\nVERSION = 2\nUNITS = ENGLISH\nDESCRIPTION = ${plan.name}\nFILE NAME = ${plan.name}\nMINUTES PERCENT\n[END COURSE HEADER]\n[COURSE DATA]\n${pts.join('\n')}\n[END COURSE DATA]\n`;
}
const _B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function _wkB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 3) {
    const n = (u8[i] << 16) | ((u8[i + 1] || 0) << 8) | (u8[i + 2] || 0);
    s += _B64[n >> 18 & 63] + _B64[n >> 12 & 63] + (i + 1 < u8.length ? _B64[n >> 6 & 63] : '=') + (i + 2 < u8.length ? _B64[n & 63] : '=');
  }
  return s;
}
// nil / null for a rest day or a session without structure
function _wkExport(s, o) {
  const plan = _wkPlan(s, o);
  if (!plan) return null;
  const hr = _wkUseHr(o || {});
  if (plan.run) return { name: plan.name, fileBase: `Health Coach - ${plan.name}`.replace(/[\/\\:*?"<>|]/g, '-'), seconds: plan.seconds, sport: 'run',
                         targets: (o || {}).mode !== 'hr' && plan.tp > 0 ? 'pace' : 'hr', zwo: null, mrc: null, fitBase64: _wkB64(_wkFit(plan, o)) };
  // B82: venue tells the app which files to offer: indoor = FIT, .zwo and .mrc (ERG); outdoor = FIT only (with laps and ranges)
  return { name: plan.name, fileBase: `Health Coach - ${plan.name}`.replace(/[\/\\:*?"<>|]/g, '-'), seconds: plan.seconds, venue: (s && s.venue) || null,
           targets: hr ? 'hr' : 'power', zwo: _wkZwo(plan), mrc: _wkMrc(plan), fitBase64: _wkB64(_wkFit(plan, o)) };
}

// ── Race day (B73) ────────────────────────────────────────────────────────────
// model.raceDay (next A or B race within 21 days, else null) and CoachEngine.raceDay(c, raceId, today) for any planned
// race: countdown and taper status, pacing guide, race fuel plan, checklists and the forecast (within 7 days).
// Strings: headlines ≤ 90 characters, `lines` ≤ 160. Plain language, generic, no medical claims; everything is a guide.
// Pacing: the race's expected IF (_evIF) is the anchor. Flat = IF − 0.05 … IF − 0.01, climbs = IF … IF + 0.06 (cap 1.00,
//   1.05 up to an hour), last hour = IF − 0.03 … IF + 0.03; overall band IF − 0.04 … IF + 0.01. Watts = FTP × IF.
//   Heart rate (% of LTHR) by duration: ≤1 h 95–102, ≤2 h 90–97, ≤3 h 87–94, ≤5 h 83–90, longer 80–88; flat = lower half,
//   climbs and the end = upper half. Without an FTP (or on a run) heart rate and feel only.
// Fuel: the race band of _carbBand (A race: top, B race: middle), one 500 ml bottle (30 g) an hour plus 25 g gels.
//   Fluid 500–750 ml/h, sodium 300–600 mg/h; with a forecast of 25 °C+ 750–1000 ml and 500–700 mg, 30 °C+ 750–1250 ml and 600–1000 mg.
//   Carb loading: 1.5 h and longer 6–8 g/kg the day before; 3 h and longer also two days before.
function _rdPhase(e, d) {
  if (d === 0) return { key: 'race', label: 'Race day' };
  if (e.prio === 'A') {
    const T = _taperDays(e);
    const key = d <= 6 ? 'raceweek' : d <= T ? 'taper' : d <= T + 14 ? 'peak' : d <= T + 70 ? 'build' : 'base';
    return { key, label: { raceweek: 'Race week', taper: 'Taper', peak: 'Peak', build: 'Build', base: 'Base' }[key] };
  }
  return d <= _miniTaper(e) ? { key: 'minitaper', label: 'Mini-taper' } : { key: 'build', label: 'Training week' };
}
function _rdWeek(e, d, ph) {
  if (d === 0) return 'Race day: openers are done. Warm up, start easy, eat on schedule.';
  if (d === 1) return 'Short opener ride, then feet up: eat well, prepare, sleep.';
  if (ph.key === 'raceweek' || ph.key === 'minitaper') return 'Volume about half, short and sharp, one rest day, opener the day before.';
  if (ph.key === 'taper') return 'Volume comes down, intensity stays. You should feel fresher every day.';
  if (ph.key === 'peak') return 'Last hard weeks: key sessions and a long ride, then the taper begins.';
  return 'Normal training week: the race adds a mini-taper in its last days.';
}
function _raceDay(c, e, today) {
  const d = _span(today, e.date);
  if (d < 0) return null;
  const S = t => _clip(t, 90), D = t => _clip(t, 160);
  const hours = e.hours, min = Math.round(hours * 60), run = RUN_EV.includes(e.sport), aRace = e.prio === 'A';
  const f = c.ftp, L = _lthr(c), usePw = !!f && !c._hr && !run;
  const ph = _rdPhase(e, d), T = aRace ? _taperDays(e) : _miniTaper(e);
  const wx = d <= 6 ? _wxDay(c, e.date, { dur: min }) : null;
  const heat = wx && wx.tmax != null ? (wx.tmax >= WX.hot ? 2 : wx.tmax >= WX.heat ? 1 : 0) : null;
  // 1. countdown
  const daysText = d === 0 ? 'Race day' : d === 1 ? 'Tomorrow' : `${d} days to go`;
  const taperTxt = d === 0 ? 'Taper done' : d <= T ? `In the ${aRace ? 'taper' : 'mini-taper'}: day ${T - d + 1} of ${T}`
                 : `${aRace ? 'Taper' : 'Mini-taper'} starts in ${d - T} day${d - T === 1 ? '' : 's'}`;
  const countdown = { days: d, text: S(`${daysText} · ${e.name}`), phase: ph.key, phaseLabel: ph.label, taperDays: T, taper: S(taperTxt), week: S(_rdWeek(e, d, ph)),
    lines: [D(`${e.prio} race, ${EV_LABEL[e.sport]}, ${_fmtDay(e.date)}, about ${_fmtH(hours * 3600)}${e.elev ? `, ${Math.round(e.elev)} m climbing` : ''}${e.est ? ' (estimated)' : ''}.`),
            D(`Expected intensity: IF about ${e.ifv.toFixed(2)} over the whole race.`)] };
  // 2. pacing
  const b = e.ifv, cap = hours <= 1 ? 1.05 : 1.0, q = x => +Math.min(cap, Math.max(0.4, x)).toFixed(2);
  const IFB = { all: [q(b - 0.04), q(b + 0.01)], flat: [q(b - 0.05), q(b - 0.01)], climb: [q(b), q(b + 0.06)], last: [q(b - 0.03), q(b + 0.03)] };
  const hp = hours <= 1 ? [95, 102] : hours <= 2 ? [90, 97] : hours <= 3 ? [87, 94] : hours <= 5 ? [83, 90] : [80, 88], hm = Math.round((hp[0] + hp[1]) / 2);
  const HR = { all: hp, flat: [hp[0], hm], climb: [hm, hp[1]], last: [hm, hp[1]] };
  const seg = (key, label, note) => ({ key, label, if: `${IFB[key][0].toFixed(2)}–${IFB[key][1].toFixed(2)}`,
    watts: usePw ? `${Math.round(f * IFB[key][0])}–${Math.round(f * IFB[key][1])} W` : null,
    hr: `${Math.round(L * HR[key][0] / 100)}–${Math.round(L * HR[key][1] / 100)} bpm`, note: S(note) });
  const lastLbl = hours >= 2 ? 'Last hour' : 'Last 10 min';
  const hilly = e.elev && hours > 0 ? e.elev / hours >= 600 : false;
  const segments = [
    seg('flat', 'Flat and rolling', 'Smooth and steady; sit in the wind shadow, stay at the low end.'),
    seg('climb', 'Climbs', hilly ? 'A hilly course: steady up the climbs, never a sprint at the bottom.' : 'Short steps up are fine, then settle back to the flat band.'),
    seg('last', lastLbl, hours >= 2 ? 'Hold the band; only with 20 min to go and good legs, go to the top.' : 'Keep the band, then give what is left in the last 10 min.')];
  const pacing = {
    mode: usePw ? 'power' : 'hr', ifBand: IFB.all, ifText: `IF ${IFB.all[0].toFixed(2)}–${IFB.all[1].toFixed(2)}`,
    summary: S(usePw ? `Overall ${Math.round(f * IFB.all[0])}–${Math.round(f * IFB.all[1])} W (IF ${IFB.all[0].toFixed(2)}–${IFB.all[1].toFixed(2)}), heart rate as a check`
                     : `Overall ${Math.round(L * HR.all[0] / 100)}–${Math.round(L * HR.all[1] / 100)} bpm, by heart rate and feel`),
    segments,
    lines: [D(`The first ${hours >= 2 ? '20 min' : '5 min'} should feel too easy. That is on purpose.`),
            D(usePw ? `Watts are ${Math.round(f)} W FTP × the intensity band; heart rate lags, so power comes first.`
                    : `Heart rate bands are % of your ${L} bpm threshold; use effort (RPE) too, HR lags on short climbs.`),
            D(hours >= 2 ? 'Heart rate drifts up over the hours and in the heat; hold the power or effort, not the number.' : 'Do not go over the top band early: it costs more at the end than it gains.')],
  };
  // 3. fuel
  const band = _carbBand(min, b, run, true);
  const carbs = band ? Math.round((aRace ? band.hi : (band.lo + band.hi) / 2) / 5) * 5 : 0;
  const gels = carbs ? Math.max(0, Math.round((carbs - FUEL_DRINK_G) / FUEL_GEL_G)) : 0, perH = carbs ? FUEL_DRINK_G + gels * FUEL_GEL_G : 0;
  const fluid = min < 30 ? null : heat === 2 ? '750–1250 ml/h' : heat === 1 ? '750–1000 ml/h' : '500–750 ml/h';
  const sodium = min < 60 ? null : heat === 2 ? '600–1000 mg/h' : heat === 1 ? '500–700 mg/h' : '300–600 mg/h';
  const nH = Math.max(1, Math.ceil(hours)), perHour = [];
  if (carbs) {
    const g = n => `${n} gel${n === 1 ? '' : 's'}`;
    if (hours >= 3 && gels) { perHour.push({ hour: 'Hour 1', text: S('1 bottle (30 g), gels start in hour 2') });
      if (nH >= 2) perHour.push({ hour: nH > 2 ? `Hours 2–${nH}` : 'Hour 2', text: S(`1 bottle + ${g(gels)} (about ${perH} g)`) }); }
    else perHour.push({ hour: nH > 1 ? `Hours 1–${nH}` : 'Hour 1', text: S(`1 bottle${gels ? ` + ${g(gels)}` : ''} (about ${perH} g), first sips within 20 min`) });
  }
  const totG = perH ? Math.round(perH * hours / 5) * 5 : 0, nGels = gels ? Math.round(gels * (hours >= 3 ? hours - 1 : hours)) : 0;
  const loadDay = hours >= 1.5 ? '6–8 g carbs per kg body weight, low in fibre' : null;
  const fuel = {
    carbs: carbs ? S(`${band.lo}–${band.hi} g/h (aim ${carbs})`) : 'Sips only', carbsLo: band ? band.lo : null, carbsHi: band ? band.hi : null, carbsTarget: carbs || null,
    fluid, sodium, perHour,
    total: carbs ? S(`About ${totG} g in total: ${Math.ceil(hours)} bottle${Math.ceil(hours) === 1 ? '' : 's'}${nGels ? `, ${nGels} gels, plus 2 spare` : ''}`) : null,
    heat: heat ? { level: heat, tmax: Math.round(wx.tmax), line: S(heat === 2 ? `Hot, ${Math.round(wx.tmax)} °C: more drink and salt, cold bottles, start easy` : `Warm, ${Math.round(wx.tmax)} °C: more drink and salt than usual`) }
               : heat === 0 ? { level: 0, tmax: Math.round(wx.tmax), line: S(`${Math.round(wx.tmax)} °C forecast: the usual amounts`) } : null,
    load: loadDay ? { twoDays: hours >= 3 ? S(`2 days before: ${loadDay}`) : null, dayBefore: S(`Day before: ${loadDay}`), note: S('Familiar food only; carbs mostly from rice, pasta, bread, potatoes, fruit.') }
                  : { twoDays: null, dayBefore: S('Normal, carb-rich meals; no loading needed.'), note: null },
    breakfast: S(hours < 1 ? 'Normal carb-rich meal 2–3 h before' : 'Breakfast 2–3 h before: 1–2 g carbs per kg, low in fibre'),
    lines: [D(heat === null ? 'No forecast yet (7 days ahead): in hot or humid weather add about 250 ml an hour.' : 'Amounts use the forecast for race day; check again the day before.'),
            D(aRace ? 'Use only what you have practised on long training rides.' : 'Use food and drink you know from training.'),
            D('Eat and drink by the clock (every 15–20 min), not when you feel hungry.')],
  };
  // 4. checklists
  const gravel = e.sport === 'gravel' || e.sport === 'mtb';
  const kit = heat ? 'light kit, sunscreen, spare bottle' : wx && wx.tmax != null && wx.tmax < 10 ? 'warm layers, gloves, arm warmers' : wx && wx.rain >= 1 ? 'rain jacket, spare gloves' : 'kit for the forecast, helmet, shoes, number';
  const dayBefore = [
    S(run ? 'Shoes, kit and number laid out; nothing new on race day' : `Bike check: tyres and pressure, chain, brakes${gravel ? ', sealant, spare tube' : ''}`),
    S(`Kit ready: ${kit}`),
    S(`Fuel prep: mix ${Math.ceil(hours)} bottle${hours > 1 ? 's' : ''}${gels ? `, count ${nGels + 2} gels` : ''}, pack spares`),
    S(loadDay ? `Eat: ${loadDay}, familiar food` : 'Eat normal, familiar, carb-rich meals'),
    S('Sleep: usual bedtime, alarm set, start time and route checked')];
  const wu = hours >= 3 ? `10–15 min easy, then 2 × 1 min building${usePw ? ` to ${Math.round(f * 1.05)}–${Math.round(f * 1.15)} W` : ' to race effort'}, 2–3 min easy between`
    : hours <= 1 ? `20 min easy, then 3 × 1 min building${usePw ? ` to ${Math.round(f * 1.05)}–${Math.round(f * 1.15)} W` : ' to race effort'}, 2 × 10 s sprints`
    : `30 min easy, then 4 × 1 min building${usePw ? ` to ${Math.round(f * 1.05)}–${Math.round(f * 1.15)} W` : ' to race effort'}, 2 × 10 s sprints`;
  const morning = [
    S('Get up 3 h before the start; a drink of water straight away'),
    S(hours < 1 ? 'Breakfast 2–3 h before: normal, carb-rich' : 'Breakfast 2–3 h before: 1–2 g carbs per kg, low fibre'),
    S(`Warm-up: ${wu}`),
    S(`Bottles filled${gels ? ', gels in the pockets' : ''}, number on, a last toilet stop`),
    S(hours >= 1 ? 'Small carb snack or sips 30–60 min before the start' : 'A few sips of sports drink before the start')];
  // 5. weather
  const weather = wx ? { line: S(wx.line), icon: wx.icon, tmax: wx.tmax, tmin: wx.tmin, rain: wx.rain, wind: wx.wind, gust: wx.gust, from: wx.from, to: wx.to, heat: wx.heat } : null;
  return { id: e.id, name: e.name, date: e.date, label: _fmtDay(e.date), priority: e.prio, sport: e.sport, sportLabel: EV_LABEL[e.sport], dur: _fmtH(hours * 3600),
           daysTo: d, headline: countdown.text, countdown, pacing, fuel, checklist: { dayBefore, morning }, weather,
           notes: [D('A guide, not a rule: how you feel on the day beats any number.')] };
}
function _raceDayNext(c, today) {
  const e = (c._events || []).find(x => (x.prio === 'A' || x.prio === 'B') && _span(today, x.date) >= 0 && _span(today, x.date) <= 21);
  return e ? _raceDay(c, e, today) : null;
}

// ── Gravel and durability (B78) ───────────────────────────────────────────────
// Durability (fatigue resistance): your best 5 and 20 min power after 2000 kJ of work in a ride, as a share of your fresh
// best in the same 90 days. Source: coach.json `durab` {v, rows: [[date, kj, p5, p20, a5, a20], …]} (Worker and Python:
// power_mmp coachDurability, the last 180 days), or power.json attached as c.power (tests, web). Needs 3 rides past
// 2000 kJ with power in 90 days, else ready: false with the reason. Levels as the Power tab: g ≥ 95 %, a ≥ 88 %, r below.
const DUR_DAYS = 90, DUR_MIN = 3;
function _durRows(c) {
  if (c.durab && Array.isArray(c.durab.rows)) return c.durab.rows;
  const P = c.power && c.power.activities ? c.power : null;
  if (!P) return null;
  const D = P.durations || [], KL = P.kj_levels || [], KD = P.kj_durations || [];
  const i5 = D.indexOf(300), i20 = D.indexOf(1200), L = KL.indexOf(2000), j5 = KD.indexOf(300), j20 = KD.indexOf(1200);
  return P.activities.map(a => { const k = a.k && L >= 0 ? a.k[L] : null, p = a.p || [];
    return [a.date, a.kj, p[i5] != null ? p[i5] : null, p[i20] != null ? p[i20] : null, k && j5 >= 0 ? k[j5] : null, k && j20 >= 0 ? k[j20] : null]; });
}
function _durWindow(rows, from, to) {
  const W = rows.filter(r => r[0] >= from && r[0] <= to);
  const mx = i => W.reduce((m, r) => (r[i] != null && (m == null || r[i] > m) ? r[i] : m), null);
  const long = W.filter(r => r[4] != null || r[5] != null);
  const f5 = mx(2), f20 = mx(3), a5 = mx(4), a20 = mx(5);
  const pct = (a, f) => (a != null && f ? Math.min(100, Math.round(a / f * 100)) : null);
  return { n: long.length, pct5: pct(a5, f5), pct20: pct(a20, f20) };
}
function _durability(c, today) {
  const rows = _durRows(c);
  if (!rows) return null;
  const now = _durWindow(rows, _addDays(today, -(DUR_DAYS - 1)), today);
  const prev = _durWindow(rows, _addDays(today, -(2 * DUR_DAYS - 1)), _addDays(today, -DUR_DAYS));
  if (now.n < DUR_MIN || (now.pct20 == null && now.pct5 == null)) {
    return { ready: false, rides: now.n, need: DUR_MIN,
             reason: `Needs ${DUR_MIN} rides past 2000 kJ with power in ${DUR_DAYS} days (${now.n} so far).` };
  }
  const v = now.pct20 != null ? now.pct20 : now.pct5;
  const pv = prev.n >= DUR_MIN ? (now.pct20 != null ? prev.pct20 : prev.pct5) : null;
  const level = v >= 95 ? 'g' : v >= 88 ? 'a' : 'r';
  const trend = pv == null ? null : v - pv >= 3 ? 'up' : v - pv <= -3 ? 'down' : 'steady';
  const what = now.pct20 != null ? '20-min' : '5-min';
  const text = `After 2000 kJ you hold ${v}% of your best ${what} power. ` +
    (level === 'g' ? 'Good fatigue resistance.' : level === 'a' ? 'Fair fatigue resistance: long rides with late efforts build it.'
                   : 'Your power fades late in long rides: long rides with late efforts and 30/30 surges build it.');
  return { ready: true, rides: now.n, pct20After2000: now.pct20, pct5After2000: now.pct5, level, trend,
           trendText: trend == null ? null : trend === 'up' ? `Up from ${pv}% in the 90 days before.` : trend === 'down' ? `Down from ${pv}% in the 90 days before.` : 'Steady against the 90 days before.',
           text };
}
// model.durability: null fields when the gate is not met (the card shows the reason)
const _durOut = D => D.ready
  ? { ready: true, window: DUR_DAYS, rides: D.rides, pct20After2000: D.pct20After2000, pct5After2000: D.pct5After2000, trend: D.trend,
      trendText: D.trendText, level: D.level, text: D.text }
  : { ready: false, window: DUR_DAYS, rides: D.rides, pct20After2000: null, pct5After2000: null, trend: null, trendText: null, level: null,
      reason: D.reason, text: D.reason };
// Late efforts in the long ride from the race length: 2 × 10 min under 4 h, 2 × 15 to 5 h, 2 × 20 to 6 h, 3 × 15 beyond.
const _lateFor = h => h < 4 ? { reps: 2, on: 10 } : h < 5 ? { reps: 2, on: 15 } : h < 6 ? { reps: 2, on: 20 } : { reps: 3, on: 15 };

// ── Power profile (B77) ───────────────────────────────────────────────────────
// CoachEngine.power(src, opts): the Power tab. src = power.json ({durations, activities[{id, date, name, sport, indoor, kj,
// mt, p[], k[][]}], weight{series, fallback}}) or a coach object carrying it as c.power. Pure function of src + opts:
//   opts = { today, window: all|42d|90d|season|year|lastyear|custom, from, to, year, compare: all|prev|lastyear|none|<window>,
//            sport: all|road|gravel|mtb|indoor, sex: m|f, ftp (the plan's FTP, shown next to the modelled one), terms }
// Models: 2-parameter critical power (Monod work-time line over 2-20 min), and the omni-domain power-duration model
// (OmPD, Puccio et al. 2023) over 1 s-5 h, fitted to the upper envelope of the curve. Methodology: "Power profile".
const PW_WIN = { all: 'All time', '42d': 'Last 42 days', '90d': 'Last 90 days', season: 'This season', year: 'This year',
  lastyear: 'Last year', custom: 'Custom range', prev: 'Previous period', none: 'None' };
const PW_SPORT = { all: 'All bike', road: 'Road', gravel: 'Gravel', mtb: 'MTB', indoor: 'Indoor' };
const PW_KEYS = [5, 60, 300, 'ftp'];
// W/kg, [top, bottom] of a Coggan-style power profile table (Allen & Coggan); 8 equal bands between them (approximate)
const PW_TABLE = {
  m: { 5: [24.04, 10.17], 60: [11.50, 5.64], 300: [7.60, 2.33], ftp: [6.40, 1.86] },
  f: { 5: [19.42, 8.87], 60: [9.29, 4.79], 300: [6.61, 2.21], ftp: [5.69, 1.50] },
};
const PW_BANDS = ['Untrained', 'Fair', 'Moderate', 'Good', 'Very good', 'Excellent', 'Exceptional', 'World class'];
const PW_NAME = { 5: 'Sprint (5 s)', 60: 'Anaerobic (1 min)', 300: 'VO2max (5 min)', ftp: 'Threshold (FTP)' };
const PW_PLAIN = { 5: 'sprint (5 s)', 60: 'one-minute efforts such as short climbs and attacks', 300: 'hard five-minute efforts (VO2max)',
  ftp: 'threshold, the power you can hold for about an hour' };
const PW_PHENO = {
  sprinter: ['Sprinter', 'Your short, explosive power stands out against your endurance power.'],
  pursuiter: ['Pursuiter', 'You are strongest in hard efforts of one to five minutes.'],
  tt: ['Time trialist', 'Your sustained power is your strongest point; short sprints are relatively weaker.'],
  allrounder: ['All-rounder', 'Your profile is balanced: no duration stands out.'],
};
const PW_RECORD_DURS = [5, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200, 10800, 14400, 18000];
const PW_TREND_DURS = [60, 300, 1200, 3600];
const PW_TCP = 1800;                    // OmPD: duration up to which CP is held without decline (Puccio et al.)
const PW_A_LO = 0.03, PW_A_HI = 0.13, PW_A_DEF = 0.06;   // OmPD decay A as a share of CP: bounds and the typical value (B89)
const PW_FTP_F = { 1200: 0.95, 1800: 0.98, 3600: 1.0 };  // FTP from a tested effort (the plan's FTP_FACTORS, 20-60 min)
const PW_LOOK = 182;                    // days: older efforts the FTP may fall back on when the window has no threshold effort

function _pwLabel(d) {
  if (d < 60) return `${d} s`;
  if (d < 3600) { const m = Math.floor(d / 60), s = d % 60; return s ? `${m} min ${String(s).padStart(2, '0')}` : `${m} min`; }
  const h = Math.floor(d / 3600), m = Math.round((d % 3600) / 60);
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
}
function _pwSportOk(a, s) {
  if (s === 'indoor') return !!a.indoor;
  if (s === 'road') return !a.indoor && a.sport === 'Ride';
  if (s === 'gravel') return !a.indoor && a.sport === 'GravelRide';
  if (s === 'mtb') return !a.indoor && a.sport === 'MountainBikeRide';
  return true;
}
function _pwWindow(key, today, o) {
  const y = +today.slice(0, 4), mo = +today.slice(5, 7);
  let from = null, to = today;
  if (key === '42d') from = _addDays(today, -41);
  else if (key === '90d') from = _addDays(today, -89);
  else if (key === 'season') from = `${mo >= 11 ? y : y - 1}-11-01`;          // season starts 1 November (off-season)
  else if (key === 'year') { const yy = o && o.year ? +o.year : y; from = `${yy}-01-01`; to = yy < y ? `${yy}-12-31` : today; }
  else if (key === 'lastyear') { from = `${y - 1}-01-01`; to = `${y - 1}-12-31`; }
  else if (key === 'custom' && o && _isoOk(o.from)) { from = o.from; to = _isoOk(o.to) && o.to < today ? o.to : today; }
  else key = key === 'custom' ? 'all' : (PW_WIN[key] && key !== 'prev' && key !== 'none' ? key : 'all');
  const label = key === 'year' && from ? from.slice(0, 4) : key === 'lastyear' ? String(y - 1)
    : key === 'custom' ? `${_fmtDay(from, 'dm')} ${from.slice(0, 4)} – ${_fmtDay(to, 'dm')} ${to.slice(0, 4)}` : PW_WIN[key];
  return { key, from, to, label };
}
function _pwCompare(key, W, today, o) {
  if (!key) key = W.key === 'all' ? 'none' : 'all';
  if (key === 'none') return null;
  if (key === 'prev') {
    if (!W.from) return null;
    const n = _span(W.from, W.to) + 1;
    return { key: 'prev', from: _addDays(W.from, -n), to: _addDays(W.from, -1), label: PW_WIN.prev };
  }
  if (key === 'sameago') {
    if (!W.from) return null;
    const sh = x => `${+x.slice(0, 4) - 1}${x.slice(4)}`.replace(/-02-29$/, '-02-28');
    return { key, from: sh(W.from), to: sh(W.to), label: 'A year earlier' };
  }
  return _pwWindow(key, today, o);
}
// Weight on a day: the latest weight on or before it (the first one for older days), else the profile / settings weight.
function _pwWeightFn(P) {
  const S = (P.weight && P.weight.series) || [], fb = P.weight && P.weight.fallback ? +P.weight.fallback : null;
  return (iso) => {
    if (!S.length) return fb;
    let lo = 0, hi = S.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (S[m][0] <= iso) lo = m + 1; else hi = m; }
    return lo ? S[lo - 1][1] : S[0][1];
  };
}
const _pwIn = (a, W) => (!W.from || a.date >= W.from) && a.date <= W.to;
const _r1 = x => Math.round(x * 10) / 10, _r2 = x => Math.round(x * 100) / 100;
// Best per duration over a set of rides: [{d, w, wkg, id, date, name} | null] aligned with P.durations
function _pwCurve(P, acts, wt) {
  const D = P.durations, best = D.map(() => null);
  for (const a of acts) {
    const p = a.p || [];
    for (let i = 0; i < p.length && i < D.length; i++) {
      if (p[i] != null && (!best[i] || p[i] > best[i].w)) best[i] = { d: D[i], w: p[i], id: a.id, date: a.date, name: a.name };
    }
  }
  for (const b of best) if (b) { const kg = wt(b.date); b.wkg = kg ? _r2(b.w / kg) : null; }
  return best;
}
// OmPD (Puccio et al. 2023): P(t) = W'/t·(1 − e^(−t·(Pmax−CP)/W')) + CP, minus A·ln(t/1800) beyond 1800 s
function _pwOmpd(t, cp, wp, pmax, A) {
  const p = wp / t * (1 - Math.exp(-t * (pmax - cp) / wp)) + cp;
  return t > PW_TCP ? p - A * Math.log(t / PW_TCP) : p;
}
// Nelder-Mead minimiser (small, deterministic): f(x) over R^n from x0 with initial steps `step`
function _pwNM(f, x0, step, iters = 600) {
  const n = x0.length;
  let S = [x0.slice()];
  for (let i = 0; i < n; i++) { const x = x0.slice(); x[i] += step[i]; S.push(x); }
  let F = S.map(f);
  for (let it = 0; it < iters; it++) {
    const idx = F.map((v, i) => i).sort((a, b) => F[a] - F[b]);
    S = idx.map(i => S[i]); F = idx.map(i => F[i]);
    if (Math.abs(F[n] - F[0]) < 1e-12) break;
    const c = Array(n).fill(0);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += S[i][j] / n;
    const at = (k) => c.map((v, j) => v + k * (S[n][j] - v));
    const xr = at(-1), fr = f(xr);
    if (fr < F[0]) { const xe = at(-2), fe = f(xe); if (fe < fr) { S[n] = xe; F[n] = fe; } else { S[n] = xr; F[n] = fr; } }
    else if (fr < F[n - 1]) { S[n] = xr; F[n] = fr; }
    else {
      const xc = fr < F[n] ? at(-0.5) : at(0.5), fc = f(xc);
      if (fc < Math.min(fr, F[n])) { S[n] = xc; F[n] = fc; }
      else { for (let i = 1; i <= n; i++) { S[i] = S[i].map((v, j) => S[0][j] + 0.5 * (v - S[0][j])); F[i] = f(S[i]); } }
    }
  }
  let b = 0; for (let i = 1; i <= n; i++) if (F[i] < F[b]) b = i;
  return S[b];
}
// 2-parameter critical power: work = CP·t + W′ over the 2-20 min points (least squares)
function _pwCp2(pts) {
  const q = pts.filter(x => x.d >= 120 && x.d <= 1200);
  if (q.length < 3 || q[q.length - 1].d / q[0].d < 3) return null;
  const n = q.length, sx = q.reduce((s, x) => s + x.d, 0), sy = q.reduce((s, x) => s + x.w * x.d, 0);
  const sxx = q.reduce((s, x) => s + x.d * x.d, 0), sxy = q.reduce((s, x) => s + x.d * x.w * x.d, 0);
  const cp = (n * sxy - sx * sy) / (n * sxx - sx * sx), wp = (sy - cp * sx) / n;
  if (!(cp > 0) || !(wp > 500) || wp > 100000) return null;
  const mean = q.reduce((s, x) => s + x.w, 0) / n;
  let ssr = 0, sst = 0;
  for (const x of q) { ssr += (x.w - (cp + wp / x.d)) ** 2; sst += (x.w - mean) ** 2; }
  return { cp: Math.round(cp), wPrime: Math.round(wp), r2: sst > 0 ? _r2(Math.max(0, 1 - ssr / sst)) : null, n };
}
// OmPD fit to the upper envelope: relative least squares, then points well below the model (sub-maximal) are down-weighted.
// The long-duration decay A is bounded to PW_A_LO..PW_A_HI × CP (power at 60 min 91-98% of CP). When no effort of 40 min or
// more sits on the fitted curve (the long efforts were steady rides, not all-out), A is not fitted at all: it takes the
// typical PW_A_DEF × CP, so a sub-maximal long ride cannot bend the curve down and drag the FTP with it (B89).
function _pwFit(pts, cp2) {
  const q = pts.filter(x => x.w > 0);
  if (q.length < 6 || q[0].d > 15 || q[q.length - 1].d < 600) return null;
  const long = q.some(x => x.d > PW_TCP + 600);
  const pAt = d => { const x = q.find(y => y.d >= d); return x ? x.w : q[q.length - 1].w; };
  const a0 = Math.log((PW_A_DEF - PW_A_LO) / (PW_A_HI - PW_A_DEF));
  const x0 = [Math.log(cp2 ? cp2.cp : 0.9 * pAt(1200)), Math.log(cp2 ? cp2.wPrime : 18000), Math.log(Math.max(pAt(1), 1.05 * pAt(5))), a0];
  let wts = q.map(() => 1), x = x0;
  const unpack = v => { const cp = Math.exp(v[0]);
    return [cp, Math.exp(v[1]), Math.exp(v[2]), long ? cp * (PW_A_LO + (PW_A_HI - PW_A_LO) / (1 + Math.exp(-v[3]))) : 0]; };
  for (let round = 0; round < 4; round++) {
    const f = v => {
      const [cp, wp, pm, A] = unpack(v);
      if (pm <= cp * 1.2 || wp < 1000 || wp > 100000) return 1e9;
      let s = 0;
      for (let i = 0; i < q.length; i++) { const r = (_pwOmpd(q[i].d, cp, wp, pm, A) - q[i].w) / q[i].w; s += wts[i] * r * r; }
      return s + (long ? 1e-6 * v[3] * v[3] : 0);
    };
    x = _pwNM(f, x, [0.1, 0.3, 0.1, long ? 1 : 0]);
    const [cp, wp, pm, A] = unpack(x);
    wts = q.map(p => (p.d > 15 && (p.w - _pwOmpd(p.d, cp, wp, pm, A)) / p.w < -0.04 ? 0.05 : 1));   // sprints are always all-out
  }
  let [cp, wp, pm, A] = unpack(x);
  const longMax = q.some((p, i) => p.d >= 2400 && wts[i] === 1);
  if (!longMax) A = PW_A_DEF * cp;                     // no all-out effort of 40 min or more: the typical decay
  const env = q.filter((p, i) => wts[i] === 1);
  const res = env.map(p => (p.w - _pwOmpd(p.d, cp, wp, pm, A)) / p.w);
  const rmse = Math.sqrt(res.reduce((s, r) => s + r * r, 0) / Math.max(1, res.length));
  const lw = env.map(p => Math.log(p.w)), lm = lw.reduce((s, v) => s + v, 0) / Math.max(1, lw.length);
  let ssr = 0, sst = 0;
  env.forEach((p, i) => { ssr += (Math.log(_pwOmpd(p.d, cp, wp, pm, A)) - lw[i]) ** 2; sst += (lw[i] - lm) ** 2; });
  return { cp, wp, pm, A, long, longMax, rmse, r2: sst > 0 ? Math.max(0, 1 - ssr / sst) : null, nEnv: env.length, n: q.length, maxD: q[q.length - 1].d,
           near: q.filter((p, i) => wts[i] === 1 && Math.abs(res[env.indexOf(p)]) <= 0.05).map(p => p.d) };
}
// FTP from tested efforts (B89): best power × PW_FTP_F (the plan's FTP_FACTORS for 20-60 min). In the window it counts as
// it is; older efforts (up to PW_LOOK days before the window's end) count fully for 6 weeks, then lose 1% a week (at most
// 10%), like the plan's FTP. With an all-out effort of 40 min or more in the window (longMax) the model at 60 min rests on
// measured long power, so only the window's 60 min counts as a test there. Returns { win, older } = the best candidate of each kind or null.
function _pwFtpTests(P, acts, W, longMax) {
  const D = P.durations, out = { win: null, older: null }, lo = _addDays(W.to, -(PW_LOOK - 1));
  for (const a of acts) {
    if (a.date > W.to) continue;
    const inW = _pwIn(a, W);
    if (!inW && a.date < lo) continue;
    const k = inW ? 1 : 1 - Math.min(0.10, Math.max(0, _span(a.date, W.to) - 42) * 0.01 / 7);
    for (const d of Object.keys(PW_FTP_F).map(Number)) {
      if (inW && longMax && d !== 3600) continue;      // an all-out hour on the curve: only the measured hour is a test
      const i = D.indexOf(d), w = i >= 0 && a.p ? a.p[i] : null;
      if (w == null) continue;
      const v = w * PW_FTP_F[d] * k, slot = inW ? 'win' : 'older';
      if (!out[slot] || v > out[slot].v) out[slot] = { v, w, d, f: PW_FTP_F[d], k, id: a.id, date: a.date, name: a.name };
    }
  }
  return out;
}
function _pwRate(wkg, key, sex) {
  const [top, bot] = PW_TABLE[sex][key];
  const s = Math.max(0, Math.min(1, (wkg - bot) / (top - bot)));
  const band = Math.min(PW_BANDS.length - 1, Math.floor(s * PW_BANDS.length));
  return { score: _r2(s), pct: Math.round(s * 100), band, label: PW_BANDS[band] };
}

function _power(src, opts) {
  const o = opts || {};
  if (_lang(null, o) !== 'de') return _powerEn(src, o);
  return _deOut({}, _powerEn(src, { ...o, terms: 'expert' }), o.terms);     // B26: German texts, plain words on the German text
}
function _powerEn(src, opts) {
  const o = opts || {}, P = src && src.activities ? src : (src && src.power) || null;
  const today = _isoOk(o.today) ? o.today : (P && _isoOk(P.generated) ? P.generated : _iso(new Date()));
  const sport = PW_SPORT[o.sport] ? o.sport : 'all', sex = o.sex === 'f' ? 'f' : 'm';
  const W = _pwWindow(o.window || '90d', today, o), C = _pwCompare(o.compare, W, today, o);
  const D = (P && P.durations) || [];
  const base = { version: 1, asOf: today, sport, sportLabel: PW_SPORT[sport], sex, window: W, compare: C,
    durations: D, labels: D.map(_pwLabel), windows: Object.keys(PW_WIN).filter(k => k !== 'prev' && k !== 'none').map(k => ({ key: k, label: PW_WIN[k] })),
    sports: Object.keys(PW_SPORT).map(k => ({ key: k, label: PW_SPORT[k] })) };
  if (!P || !D.length) return { ...base, hasData: false, text: 'No rides with a power meter yet.' };
  const wt = _pwWeightFn(P), all = (P.activities || []).filter(a => _pwSportOk(a, sport));
  const inW = all.filter(a => _pwIn(a, W));
  const curve = _pwCurve(P, inW, wt), cmp = C ? _pwCurve(P, all.filter(a => _pwIn(a, C)), wt) : null;
  const kgNow = wt(today);
  const out = { ...base, hasData: inW.length > 0, rides: inW.length, weight: kgNow ? _r1(kgNow) : null, curve, compareCurve: cmp };
  if (!inW.length) return { ...out, text: `No ${sport === 'all' ? '' : PW_SPORT[sport].toLowerCase() + ' '}rides with power in ${W.label.toLowerCase()}.` };

  // ── models
  const pts = curve.filter(Boolean).map(b => ({ d: b.d, w: b.w }));
  const cp2 = _pwCp2(pts), F = _pwFit(pts, cp2);
  const cur = o.ftp ? Math.round(o.ftp) : null;
  let model = null, ftp = null;
  if (F) {
    const has = (lo, hi) => F.near.some(d => d >= lo && d <= hi);
    const dom = [['sprint', 1, 15], ['anaerobic', 30, 120], ['VO2max', 180, 480], ['threshold', 600, 2400]];
    const missing = dom.filter(([, lo, hi]) => !has(lo, hi)).map(x => x[0]);
    const conf = !missing.length && F.rmse <= 0.04 && inW.length >= 6 ? 'high' : missing.length <= 1 && F.rmse <= 0.07 ? 'medium' : 'low';
    // FTP (B89): the model at 60 min, never more than 3% below a tested 20-60 min effort of the window; with no all-out
    // threshold effort in the window (none on the curve, or none within 5% of an older one), older tested efforts count, decayed
    const mftp = _pwOmpd(3600, F.cp, F.wp, F.pm, F.A), T = _pwFtpTests(P, all, W, F.longMax), thr = has(600, 3600);
    let src = 'model', t = null, est = mftp;
    if (T.win && mftp < 0.97 * T.win.v) { src = 'test'; t = T.win; est = t.v; }
    // older efforts count when the window has no hard threshold effort: none on the curve, or none within 5% of the older one
    if (T.older && T.older.v > est && (!thr || !T.win || T.win.v < 0.95 * T.older.v)) { src = 'older'; t = T.older; est = t.v; }
    const ef = t ? `${_pwLabel(t.d)} ${t.w} W on ${_fmtDay(t.date, 'dm')}` : '';
    const detail = src === 'model'
      ? (T.win && T.win.v >= 0.97 * mftp ? `From the model at 60 min. Your ${_pwLabel(T.win.d)} ${T.win.w} W on ${_fmtDay(T.win.date, 'dm')} agrees.`
        : `From the model at 60 min, fitted to ${F.nEnv} of your hardest efforts.`)
      : src === 'test' ? `From your ${ef}${t.f < 1 ? ` (${Math.round(t.f * 100)}%)` : ''}. The model alone gives ${Math.round(mftp)} W.`
      : `From your ${ef}, before this window, counted at ${Math.round(t.f * t.k * 100)}%. ${thr && T.win ? 'No threshold effort in this window comes within 5% of it.' : 'No all-out threshold effort in this window.'}`;
    const fconf = src === 'older' ? 'low' : src === 'test' ? (conf === 'low' ? 'low' : 'medium')
      : thr ? conf : 'low';
    model = { cp: Math.round(F.cp), wPrime: Math.round(F.wp), pmax: Math.round(F.pm), decay: F.long ? _r1(F.A) : null,
      ftp: Math.round(est), ftpModel: Math.round(mftp), ftpFrom: 'model at 60 min', ftpSource: src, ftpDetail: detail, ftpConfidence: fconf,
      ftpEffort: t ? { d: t.d, label: _pwLabel(t.d), w: t.w, date: t.date, id: t.id, pct: Math.round(t.f * t.k * 100) } : null,
      r2: F.r2 != null ? _r2(F.r2) : null, rmsePct: _r1(F.rmse * 100), points: F.nEnv, confidence: conf, missing,
      note: conf === 'high' ? 'Good fit: hard efforts at every duration.'
        : missing.length ? `Less certain: no all-out ${missing.join(', ')} effort in this window.` : 'Less certain: your efforts scatter around the model.',
      curve: D.map(d => (d <= Math.max(F.maxD, 3600) ? Math.round(_pwOmpd(d, F.cp, F.wp, F.pm, F.A)) : null)),
      cp2 };
    const diff = cur ? Math.round((model.ftp - cur) / cur * 100) : null;
    ftp = { modelled: model.ftp, current: cur, diffPct: diff, source: src, confidence: fconf, detail,
      text: cur == null ? `Modelled FTP ${model.ftp} W.`
        : Math.abs(diff) <= 3 ? `Modelled FTP ${model.ftp} W matches the plan's ${cur} W.`
        : `Modelled FTP ${model.ftp} W is ${Math.abs(diff)}% ${diff > 0 ? 'above' : 'below'} the plan's ${cur} W. The plan keeps its own estimate.` };
  } else if (cp2) {
    model = { cp: cp2.cp, wPrime: cp2.wPrime, pmax: null, decay: null, ftp: null, ftpFrom: null, r2: cp2.r2, rmsePct: null,
      points: cp2.n, confidence: 'low', missing: [], note: 'Only the 2-20 min model: too few short or long efforts.', curve: null, cp2 };
  }

  // ── profile (W/kg at the date of each effort)
  const at = d => curve[D.indexOf(d)] || null;
  const items = PW_KEYS.map(k => {
    const b = k === 'ftp' ? null : at(k);
    const w = k === 'ftp' ? (model && model.ftp) || cur : b && b.w;
    const kg = k === 'ftp' ? kgNow : b && wt(b.date);
    const wkg = w && kg ? _r2(w / kg) : null;
    return { key: String(k), label: PW_NAME[k], d: k === 'ftp' ? null : k, w: w || null, wkg, id: b ? b.id : null, date: b ? b.date : null,
      rating: wkg != null ? _pwRate(wkg, k, sex) : null };
  });
  let profile = null;
  if (items.every(x => x.rating)) {
    const s = Object.fromEntries(items.map(x => [x.key, x.rating.score]));
    const shape = { sprinter: (s[5] + s[60]) / 2 - (s[300] + s.ftp) / 2, pursuiter: (s[60] + s[300]) / 2 - (s[5] + s.ftp) / 2,
      tt: s.ftp - (s[5] + s[60]) / 2 };
    let ph = Object.keys(shape).reduce((a, b) => (shape[b] > shape[a] ? b : a));
    if (shape[ph] < 0.08) ph = 'allrounder';
    const mean = items.reduce((t, x) => t + x.rating.score, 0) / 4, by = [...items].sort((a, b) => b.rating.score - a.rating.score);
    const strengths = by.filter(x => x.rating.score - mean >= 0.05).slice(0, 2)
      .map(x => `Strength: ${PW_PLAIN[x.key]}, rated ${x.rating.label.toLowerCase()} at ${x.wkg} W/kg.`);
    const limiters = by.reverse().filter(x => mean - x.rating.score >= 0.05).slice(0, 2)
      .map(x => `Limiter: ${PW_PLAIN[x.key]}, rated ${x.rating.label.toLowerCase()} at ${x.wkg} W/kg.`);
    profile = { items, phenotype: { key: ph, label: PW_PHENO[ph][0], text: PW_PHENO[ph][1] }, strengths, limiters,
      ftpSource: model && model.ftp ? 'modelled' : 'plan' };
  } else profile = { items, phenotype: null, strengths: [], limiters: [], ftpSource: null,
    note: kgNow ? 'Needs a 5 s, 1 min and 5 min effort and an FTP in this window.' : 'Add your weight (Apple Health or settings) to see W/kg.' };

  // ── durability: best 1/5/20 min after 1000/2000/3000 kJ of work vs the fresh best in the same window
  const KL = P.kj_levels || [], KD = P.kj_durations || [];
  const fresh = KD.map(d => (at(d) ? at(d).w : null));
  const rows = KL.map((kj, L) => {
    const best = KD.map(() => null); let n = 0;
    for (const a of inW) {
      const r = a.k && a.k[L]; if (!r) continue; n++;
      r.forEach((w, j) => { if (w != null && (!best[j] || w > best[j].w)) best[j] = { w, id: a.id, date: a.date, name: a.name }; });
    }
    return { kj, n, best, pct: best.map((b, j) => (b && fresh[j] ? Math.round(b.w / fresh[j] * 100) : null)) };
  });
  const ref = rows.slice().reverse().find(r => r.kj <= 2000 && r.pct[KD.length - 1] != null) || rows.find(r => r.pct.some(x => x != null));
  let dText = 'No ride in this window went past 1000 kJ with power.';
  let dj = -1;
  if (ref) {
    dj = ref.pct[KD.length - 1] != null ? KD.length - 1 : ref.pct.findIndex(x => x != null);
    dText = `After ${ref.kj} kJ you still hold ${ref.pct[dj]}% of your best ${_pwLabel(KD[dj])} power.`;
  }
  const durab = { levels: KL, durations: KD, labels: KD.map(_pwLabel), fresh, rows, text: dText,
    level: ref ? (ref.pct[dj] >= 95 ? 'g' : ref.pct[dj] >= 88 ? 'a' : 'r') : 'n' };
  if (profile.phenotype && ref) {
    if (ref.pct[dj] < 88) profile.limiters.push(`Limiter: fatigue resistance. After ${ref.kj} kJ your ${_pwLabel(KD[dj])} power drops to ${ref.pct[dj]}%. Long rides with efforts late build it.`);
    else if (ref.pct[dj] >= 95) profile.strengths.push(`Strength: fatigue resistance. After ${ref.kj} kJ you keep ${ref.pct[dj]}% of your ${_pwLabel(KD[dj])} power.`);
  }

  // ── records: new bests per duration in the last 90 days (sport filter, any window): the best of the last 90 days beats
  // every earlier ride (a first ride is no record). all time (records, as before); 12 months = better than the rest of the last 12 months (B89: one old indoor season or a
  // record year no longer hides every recent best); per sport = all-time bests within road, gravel, MTB, indoor (sport 'all')
  const r90 = _addDays(today, -89), r28 = _addDays(today, -27), r365 = _addDays(today, -364);
  const newBests = (acts, from) => {
    const list = [];
    for (const d of PW_RECORD_DURS) {
      const i = D.indexOf(d); if (i < 0) continue;
      const q = acts.filter(a => a.p && a.p[i] != null && a.date <= today && (!from || a.date >= from));
      let nw = null;
      for (const a of q) if (a.date >= r90 && (!nw || a.p[i] > nw.w)) nw = { w: a.p[i], a };
      if (!nw) continue;
      let old = null;                               // the best before the new one's day (a first ride is no record)
      for (const a of q) if (a.date < nw.a.date && (!old || a.p[i] > old.w)) old = { w: a.p[i], a };
      if (old && nw.w > old.w) {
        const kg = wt(nw.a.date);
        list.push({ d, label: _pwLabel(d), w: nw.w, wkg: kg ? _r2(nw.w / kg) : null, id: nw.a.id, date: nw.a.date, name: nw.a.name,
          prev: old.w, prevDate: old.a.date, gainPct: _r1((nw.w - old.w) / old.w * 100), within: nw.a.date >= r28 ? 28 : 90 });
      }
    }
    return list;
  };
  const records = newBests(all), recordsYear = newBests(all, r365);
  const recordsSport = sport !== 'all' ? [] : ['road', 'gravel', 'mtb', 'indoor'].map(k => {
    const l = newBests((P.activities || []).filter(a => _pwSportOk(a, k)));
    return { sport: k, label: PW_SPORT[k], n: l.length, durations: l.map(r => r.label) };
  }).filter(x => x.n);
  const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const recParts = [records.length ? `${pl(records.length, 'new all-time best')} in 90 days.`
    : recordsYear.length ? `${pl(recordsYear.length, 'best')} of the last 12 months in 90 days.` : 'No new bests of the last 12 months in 90 days.'];
  if (records.length && recordsYear.length > records.length) recParts.push(`${pl(recordsYear.length, 'best')} of the last 12 months.`);
  for (const x of recordsSport) recParts.push(`${x.label}: ${pl(x.n, 'new best')}.`);
  const recText = recParts.join(' ');

  // ── seasonal trend: best 1/5/20/60 min per month, last 12 months (sport filter)
  const months = []; { let y = +today.slice(0, 4), m = +today.slice(5, 7); for (let i = 0; i < 12; i++) { months.unshift(`${y}-${String(m).padStart(2, '0')}`); if (--m === 0) { m = 12; y--; } } }
  const trend = { months, labels: months.map(m => `${_MN[+m.slice(5) - 1]} ${m.slice(2, 4)}`), series: PW_TREND_DURS.filter(d => D.includes(d)).map(d => {
    const i = D.indexOf(d), w = months.map(() => null), wkg = months.map(() => null), ids = months.map(() => null);
    for (const a of all) {
      const j = months.indexOf(a.date.slice(0, 7)), v = a.p && a.p[i];
      if (j < 0 || v == null || (w[j] != null && v <= w[j])) continue;
      w[j] = v; ids[j] = a.id; const kg = wt(a.date); wkg[j] = kg ? _r2(v / kg) : null;
    }
    return { d, label: _pwLabel(d), w, wkg, ids };
  }) };

  const ph = profile.phenotype;
  const res = { ...out, model, ftp, profile, durability: durab, records, recordsYear, recordsSport, recordsText: recText, trend,
    text: model && model.ftp ? `Modelled FTP ${model.ftp} W${kgNow ? ` (${_r2(model.ftp / kgNow)} W/kg)` : ''}${ph ? `, ${ph.label.toLowerCase()}` : ''}. ${recordsYear.length || recordsSport.length ? recText : ''}`.trim()
      : `${inW.length} ride${inW.length === 1 ? '' : 's'} with power in ${W.label.toLowerCase()}.` };
  if (o.terms === 'plain') {
    const pl = s => (typeof s === 'string' ? s.replace(/\bW′/g, 'anaerobic reserve').replace(/\bCP\b/g, 'critical power') : s);
    res.text = pl(res.text); if (model) model.note = pl(model.note);
    if (ftp) ftp.text = ftp.text.replace(/\bFTP\b/g, 'threshold power');
  }
  return res;
}
// model.power: the short summary for the first screens (only when the coach object carries power.json as c.power)
function _powerSummary(c, today) {
  if (!c.power || !c.power.activities) return undefined;
  const R = _power(c.power, { today, window: '90d', ftp: c.ftp, sex: c.power_sex, terms: c._lang === 'de' ? 'expert' : c._terms });
  if (!R.hasData) return { hasData: false, text: R.text };
  const m = R.model || {};
  return { hasData: true, window: '90d', ftp: m.ftp || null, ftpCurrent: R.ftp ? R.ftp.current : null, ftpDiffPct: R.ftp ? R.ftp.diffPct : null,
    cp: m.cp || null, wPrime: m.wPrime || null, pmax: m.pmax || null, confidence: m.confidence || null,
    wkg: m.ftp && R.weight ? _r2(m.ftp / R.weight) : null, phenotype: R.profile.phenotype ? R.profile.phenotype.label : null,
    records28: R.records.filter(r => r.within === 28).length, records90: R.records.length, recordsYear90: R.recordsYear.length,
    recordsSport: R.recordsSport.map(x => ({ sport: x.sport, label: x.label, n: x.n })), recordsText: R.recordsText,
    ftpSource: m.ftpSource || null, ftpDetail: m.ftpDetail || null, ftpConfidence: m.ftpConfidence || null, durability: R.durability.text, text: R.text };
}

// Versioning (see docs/DEVELOPMENT.md, "Coach engine versioning"):
//   ENGINE_VERSION  bump on EVERY behaviour change of this file (rules, wording, numbers).
//   API_COMPAT      the contract with its consumers (coach.json input + the model's JSON shape).
//                   Bump ONLY on a breaking change; the iOS app keeps its bundled engine when the
//                   downloaded one has an API_COMPAT it does not support (CoachEngineRunner).
const ENGINE_VERSION = 42;   // 16 focus (B62), 17 power tab (B77), 18 = both; 19 progression levels (B76); 20 gravel and durability (B78); 21 style and rhythm (B80, B81); 22 sport mode: running and both (B85, B17); 23 run compliance and run levels, run fallbacks in both mode, season sport info; 24 score effect labels (debt, stress) and score history (B86); 25 power model: bounded decay, FTP from tested efforts, 12-month and per-sport bests (B89); 26 morning brief (B14 v2); 28 indoor / outdoor per weekday (B82; 27 is taken by a parallel branch); 29 German leftovers (B86); 31 week share card data (B25; 30 is taken by a parallel branch); 32 unplanned other-sport sessions scored as a swap in both mode (B89; 30 was its working number); 33 race-day profile block in session detail; 34 session formats: VO2max, threshold and sweet spot rotate weekly across formats (phase, race demand, power-curve limiter); 35 run session formats: VO2max, threshold, tempo and hill runs rotate weekly across formats (phase, run race distance, best-effort limiter; B91); 36 time in zones over 7 / 28 / 42 days for the Fitness tab (model.zoneTime); 37 strength profile and pattern-based strength, core and mobility sessions, indoor rowing alternative (B93); 38 Health redesign copy (B92): trend and readiness sentences, sleep as "7 h 12" / "−25 min", readiness contributors with usual range, status and action; 39 season days carry the full extra session (exercises, desc) for the Plan tab; 40 fitness hero: model.fitnessTrend (fitness now vs 6 weeks ago, 43-day sparkline; 39 is taken by plan extras); 41 exercise detail (B99): CoachEngine.exercise / exerciseJSON (steps, common mistakes, animated figure, swaps), no model change; 42 gravel (GRV) and anaerobic (AN) families rotate weekly across formats with variants (B90 follow-up)
const API_COMPAT = 1;

return {
  engineVersion: ENGINE_VERSION,
  apiCompat: API_COMPAT,
  model,
  plain: (s, lang) => (lang === 'de' ? _plainDeStr(s) : _plainStr(s)),   // B65: the term map for strings the apps word themselves (plain mode); B26: German words with lang 'de'
  de: { str: (s, names) => _deStr(s, names || []), missing: () => [..._DE_MISS], sentences: _deSentences, table: () => Object.keys(_deT()).length },   // B26 (tests)
  trends: (c, todayIso) => _trends(c, todayIso || _iso(new Date())),
  // Power tab (B77): curve, CP / OmPD model, profile, durability, records, trend for a window. src = power.json or c with c.power
  power: (src, opts) => _power(src, opts || {}),   // opts.lang = 'de': German texts (B26)
  powerJSON: (json, optsJson) => JSON.stringify(_power(JSON.parse(json), JSON.parse(optsJson || '{}'))),
  fuel: (c, sess, wx) => _sessFuel(c || {}, sess, wx),   // B15: fuelling for one session object (tests, previews); wx = {tmax} of the ride window (B16)
  weather: { day: _wxDay, window: _wxWindow, indoor: _wxIndoor },   // B16 (tests)
  // B18: one core / strength / mobility session from its template (kind CORE | STR | MAINT | MOB, step 0–2)
  strengthSession: (kind, step, opts) => _strSess(kind, step || 0, opts || {}),
  // B93 strength profile model (tests, previews): clean a profile, the equipment of a day, one session, the rowing alternative,
  // the substitutions of an exercise and the library (pattern, equipment, level, skip areas, neighbours)
  strength: { clean: _spClean, ctx: (p, gym) => _spCtx(_spClean(p || {}), !!gym), fits: _spFits,
              session: (kind, profile, o) => { const x = o || {}; return _spSession(kind, { ...x, ctx: _spCtx(_spClean(profile || {}), !!x.gym) }); },
              row: _spRow, subs: (id, profile, gym) => _spSubs(id, _spCtx(_spClean(profile || {}), !!gym), new Set()),
              library: () => Object.fromEntries(Object.entries(EXERCISES).map(([k, e]) => [k, { name: e.name, pattern: e.pat, req: e.req || '', level: e.lvl,
                unilateral: !!e.uni, areas: e.areas || [], sub: e.sub || [], load: e.load || 'bw' }])) },
  // UX PR 1: readiness level + 0-100 score for one day, without the plan (tests, previews)
  // B58: daily scores without the plan (tests, previews). opts = { now (ISO time), plan: { tss, rest, level } }
  scores: (c, todayIso, opts) => { const d = todayIso || _iso(new Date()), o = opts || {}, R = _readiness(c, d);
    return _scores(c, d, R, _readinessScore(c, d, R), o.plan || null, o.now ? new Date(o.now) : _scNow(c, d), !!o.history); },
  readiness: (c, todayIso) => { const d = todayIso || _iso(new Date()), R = _readiness(c, d);
    return { level: R.level, label: R.label, confidence: R.confidence, hasData: R.hasData, ..._readinessScore(c, d, R) }; },
  // Focus (B62): the resolved settings without running the model (web terms switch, previews), and the presets
  focus: { prefs: (c) => { const P = _prefs(c || {}); return { focus: P.focus, terms: P.terms, modules: P.modules }; },
           layout: (focus, modules) => _layout(FOCUS_PREFS.includes(focus) ? focus : 'performance', _cleanModules(modules)),
           options: _focusOptions, modules: COACH_MODULES.map(([id, label]) => ({ id, label })) },
  modelJSON: (json, todayIso, optsJson) => JSON.stringify(model(JSON.parse(json), todayIso, JSON.parse(optsJson || '{}'))),
  // Season plan (B59): the days of one week of model.season ("tap a week"), the same planner as the Coach tab.
  // monday: any day of the week; null when the week is outside the season. Runs the model (same input, same day).
  seasonWeek: (c, monday, todayIso, opts) => _seasonWeek(c, monday, todayIso, opts),
  // Race day (B73): countdown, pacing, fuel, checklists and weather for a planned race (null when past or unknown)
  raceDay: (c, raceId, todayIso, opts) => { const t = todayIso || _iso(new Date()); model(c, t, opts);
    const e = (c._events || []).find(x => x.id === String(raceId)); return e ? _outFor(c, _raceDay(c, e, t)) : null; },
  raceDayJSON: (json, raceId, todayIso, optsJson) => JSON.stringify(CoachEngine.raceDay(JSON.parse(json), raceId, todayIso, JSON.parse(optsJson || '{}'))),
  seasonWeekJSON: (json, monday, todayIso, optsJson) => JSON.stringify(_seasonWeek(JSON.parse(json), monday, todayIso, JSON.parse(optsJson || '{}'))),
  // Workout files (B06): plan = the steps, fit() = Uint8Array, exportJSON = every format for the iOS share sheet
  workout: { plan: _wkPlan, profile: _wkProfile, fit: (s, o) => { const p = _wkPlan(s, o); return p ? _wkFit(p, o) : null; },
             zwo: (s, o) => { const p = _wkPlan(s, o); return p && !p.run ? _wkZwo(p) : null; },
             mrc: (s, o) => { const p = _wkPlan(s, o); return p && !p.run ? _wkMrc(p) : null; }, export: _wkExport },
  // B85 running: thresholds, rTSS / hrTSS of one run, the run zones, one run session at a level (tests, previews; no plan)
  run: { thresholds: (c, todayIso) => _runThr(c, todayIso || _iso(new Date()), _prefs(c)), tss: (a, rt) => _runTss(a, rt), zones: _runZones,
         ladder: RUN_LADDER, label: _runLabel,
         // B91 session formats: ladders, variants, caps, the rotation (as the plan sees it), race kind and limiter;
         // session(c, code, level, rt, opts): opts.fmt / opts.variant / opts.short pick the format, slot and short version
         formats: RUN_FMT, variants: RUN_VAR, slots: RUN_SLOTS, formatOrder: RFMT_ORDER, classic: RFMT_CLASSIC, raceKind: _rfmtRaceKind, limiter: _rfmtLimiter,
         rotation: (c, fam, monday, todayIso) => { model(c, todayIso || monday); const W = c._lvlRunMon || c._lvlRun, li = _runIdx(fam, Math.max(1, W && W[fam] != null ? W[fam] : 2));
           return { ..._fmtWeek(c, fam, _mondayOf(monday), li), li, limiter: c._rfmtLim }; },
         rotationState: fam => ({ cr: Object.fromEntries(RFMT_ORDER[fam].map(f => [f, 0])), last: [], hist: [], use: {}, n: 0, k: {} }),
         rotationStep: (st, fam, key, li) => _fmtStep(st, fam, { key, ev: null }, { key: null, dur: false }, li),
         session: (c, code, level, rt, opts) => { const o = opts || {}, fam = String(code);
           return _runSess({ ...c, _rt: rt || _runThr(c, c.generated || _iso(new Date()), _prefs(c)), _lvlRun: Object.fromEntries(RUN_FAMS.map(f => [f, level || 2])), _lvlRunW: null,
                             _rfmt: o.fmt ? { [fam]: o.fmt } : null, _rfmtK: null, _rfmtWhy: null, _rfmtVar: o.variant != null ? { [fam]: o.variant } : null }, code, 1, 1, !!o.short); } },
  // Progression levels (B76): the ladders, and one session at a given level (tests, previews; no plan)
  // Session formats (variety): the format ladders, and opts.fmt picks the format of the session (else the classic one)
  // rotation(c, fam, monday, today): the week's format { f, alt, why } as the plan sees it on `today` (runs the model on c)
  // slots, signature and a bare rotation (state, one week by context key) for tests of the no-repeat rule
  progression: { ladder: PROG_LADDER, formats: PROG_FMT, variants: PROG_VAR, slots: FMT_SLOTS, signature: _kSig, label: _progLabel,
                 near: (a, b) => (a.fmt || null) === (b.fmt || null) && _kNear(a, b), differs: _kDiffers, descOk: _descOk,
                 rotationState: fam => ({ cr: Object.fromEntries(FMT_ORDER[fam].map(f => [f, 0])), last: [], hist: [], use: {}, n: 0, k: {} }),
                 rotationStep: (st, fam, key, li) => _fmtStep(st, fam, { key, ev: null }, { key: null, dur: false }, li), formatOrder: FMT_ORDER, raceKind: _fmtRaceKind,
                 rotation: (c, fam, monday, todayIso) => { model(c, todayIso || monday); const li = _progIdx(fam, Math.max(1, c._lvl && c._lvl[fam] != null ? c._lvl[fam] : PROG_DEFAULT[fam]));
                   return { ..._fmtWeek(c, fam, _mondayOf(monday), li), li, limiter: c._fmtLim }; },
                 session: (c, code, level, opts) => { const o = opts || {}, fam = code.replace(/^(END|LONG)\d+$/, '$1');
                   const cc = { ...c, _hr: o.mode === 'hr', _lvl: { [fam]: level }, ...(o.fmt ? { _fmt: { [fam]: o.fmt } } : {}), ...(o.variant != null ? { _fmtVar: { [fam]: o.variant } } : {}) };
                   return _sess(cc, code, 1, 1, !!o.short, o.venue || null); } },
  // Exercise detail (B99): one exercise of the B18 / B93 library for the detail sheet, on demand (not in the model).
  // opts = { lang, subs (the session row's swaps), profile (strength profile), gym }; ids / lib for tests and tools
  exercise: (id, opts) => _exercise(String(id), opts || {}),
  exerciseJSON: (id, optsJson) => JSON.stringify(_exercise(String(id), JSON.parse(optsJson || '{}'))),
  exercises: { ids: () => Object.keys(_exdLib()), lib: () => _exdLib(), pose: (id, f, ov) => _exdPose(_exdLib()[id], f, ov || {}), joints: EXD_J, len: EXD_LEN, steps: EXD_STEPS },
  workoutProfileJSON: (sessJson, optsJson) => JSON.stringify(_wkProfile(JSON.parse(sessJson), JSON.parse(optsJson || '{}'))),
  workoutExportJSON: (sessJson, optsJson) => JSON.stringify(_wkExport(JSON.parse(sessJson), JSON.parse(optsJson || '{}'))),
};
})();
if (typeof globalThis !== 'undefined') globalThis.CoachEngine = CoachEngine;

export default CoachEngine;
