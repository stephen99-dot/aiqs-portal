/**
 * deterministicPricer.js
 * Pure arithmetic pricing engine — NO AI involved.
 * Same locked quantities + same rate library = identical output every run.
 */

// For items not in the rate library, derive a sensible labour vs materials
// split from the trade/section rather than a flat 50/50 (which looks robotic).
// Labour fraction by trade; materials is the remainder.
function defaultSplitForSection(section, unit) {
  const s = (section || '').toLowerCase();
  const u = (unit || '').toLowerCase();
  let labour = 0.5;
  if (/prelim|general|management|supervis|welfare|site\s*set/.test(s)) labour = 0.6;
  else if (/demolition|strip|alteration|removal/.test(s)) labour = 0.85;
  else if (/substructure|groundwork|foundation|excavat/.test(s)) labour = 0.4;
  else if (/steel/.test(s)) labour = 0.4;
  else if (/superstructure|external\s*wall|masonry|envelope|brick|block/.test(s)) labour = 0.5;
  else if (/roof/.test(s)) labour = 0.45;
  else if (/window|door|glaz/.test(s)) labour = 0.3;
  else if (/internal\s*finish|plaster|partition|ceiling|drylin/.test(s)) labour = 0.6;
  else if (/floor\s*finish|tiling|screed/.test(s)) labour = 0.45;
  else if (/decorat|paint/.test(s)) labour = 0.8;
  else if (/fit|kitchen|bathroom|sanitary|joinery|furniture/.test(s)) labour = 0.4;
  else if (/mechanic|plumb|heat|hvac|ventilat/.test(s)) labour = 0.5;
  else if (/electric/.test(s)) labour = 0.55;
  else if (/external\s*work|drainage|landscap|paving|patio/.test(s)) labour = 0.55;
  // Supply-and-fix "Nr" product items lean materials-heavy when section is vague.
  if (labour === 0.5 && (u === 'nr' || u === 'no')) labour = 0.4;
  return { labour, materials: Math.round((1 - labour) * 100) / 100 };
}

// ═══════════════════════════════════════════════════════════════════════════
// TRADE PACKAGES & CANONICAL SECTIONS
//
// Two things a builder needs from a bill that the elemental layout alone does
// not give them:
//
//   1. Every priced line tagged with the TRADE that would carry it out, so the
//      bill can be summed by subcontract package (electrician, plumber,
//      groundworker…) as well as by element, and so markup can differ by trade
//      — 10% on the sparky's package, 20% on own labour and materials.
//   2. The same section names in the same order on every bill. Section titles
//      arrive as free text from the model ("1. Substructure & Foundations",
//      "Substructure", "SUBSTRUCTURE"); they are normalised to one canonical
//      title and sorted into the standard elemental order so two bills for two
//      jobs read the same way.
//
// Both are deterministic keyword ladders — no I/O, no model — which is why they
// live in this file rather than behind a require(): same inputs, same trade,
// same section, every run.
// ═══════════════════════════════════════════════════════════════════════════

// Canonical trade packages, in the order they print. Names line up with the
// seeded UK Master Rates `rates.trade` values where the two overlap.
const TRADES = [
  'Preliminaries',
  'Demolition & Strip-out',
  'Groundworks',
  'Brickwork & Blockwork',
  'Structural Steel',
  'Carpentry & Joinery',
  'Roofing',
  'Windows & Doors',
  'Cladding & Insulation',
  'Plastering & Drylining',
  'Tiling',
  'Flooring & Screed',
  'Decorating',
  'Kitchen & Bathroom Fit-out',
  'Plumbing & Heating',
  'Electrical',
  'Drainage & External Works',
  'Specialist Works',
  'Fees & Provisional Sums',
  'General Building',
];
const TRADE_RANK = {};
TRADES.forEach((t, i) => { TRADE_RANK[t] = i; });

// First match wins, so the specific trades sit above the broad ones: a
// "strip out electrics" line is the electrician's, not the demolition gang's;
// "roof tiles" are roofing, not tiling; "decorate window" is decorating, not
// windows. Tested against the item key (underscores → spaces) first, because
// library keys are well structured, then against the description.
const TRADE_RULES = [
  ['Fees & Provisional Sums', /provisional sum|prime cost|\bpc sum|\bp\.?c\.? sum|architect|planning (application|fee|permission)|\bcdm\b|principal designer|engineer'?s? fees?|structural engineer|building control|party wall|professional fee|design fee|statutory fee|\bfees\b/],
  ['Preliminaries', /prelim|scaffold|welfare|site (setup|set-up|establishment|management|fencing|hoarding|supervision|cabin|accommodation|security|clearance|compound)|skip hire|\bskips?\b|waste (disposal|removal)|traffic management|hoarding|temporary (works|protection|fencing|support)|insurance|snagging|project management|site manager|foreman|final clean|builders?'? clean|protection of|toilet hire|plant hire|crane hire|testing (and|&) commissioning|health (and|&) safety|\bh&s\b|o&m manual|as-built|manuals/],
  ['Electrical', /electric|rewire|consumer unit|fuse ?board|distribution board|\btpn\b|switchgear|socket|lighting|light fitting|downlight|spotlight|\bev\b|ev charg|smoke (alarm|detect)|heat detect|fire alarm|intruder alarm|\balarm\b|\bcctv\b|\btv\b|aerial|data cabl|cat ?[56]|extract(or)? fan|extract fans?|solar|\bpv\b|photovoltaic|\besb\b|metering pillar|mini pillar|tracer wire|cable|immersion heater/],
  // Screed before the heating rule: a UFH screed is the screeder's, the pipe in it is the plumber's.
  ['Flooring & Screed', /screed/],
  // The heating-specific words first, so "UFH manifold to kitchen" is plumbing, not kitchens.
  ['Plumbing & Heating', /manifold|\bufh\b|underfloor heat|boiler|radiator|cylinder|heat pump|\bashp\b|\bheating\b|heater\b|ductwork|\bahu\b|\bvrf\b|heat recovery|dry riser|sprinkler/],
  ['Demolition & Strip-out', /demoli|strip[ -]?out|soft strip|take down|break(ing)? (out|up)|remove existing|removal of|cut back|hack off|grub up|pull down|dismantl|knock (through|down)|form(ing)? opening in existing/],
  // Decorating before windows/doors: "decorate window" is the painter's.
  ['Decorating', /decorat|\bpaint(ing|er|work)?\b|emulsion|mist coat|\bgloss\b|eggshell|satinwood|undercoat|\bprimer\b|wallpaper|lining paper|\bstain\b|varnish|lacquer|caulk|make good (and|&) decorate/],
  ['Kitchen & Bathroom Fit-out', /kitchen (unit|fit|fitout|fit-out|install|worktop|supply|cupboard|island|carcass|door|sink|canopy)|kitchen$|^kitchen|worktop|bathroom (fit|suite|install|refit)|shower room|cloakroom|wet ?room fit|fit-?out|fitout|utility room fit|appliance|splashback/],
  ['Plumbing & Heating', /plumb|gas (supply|meter|pipe|safe)|pipework|sanitary|\bsvp\b|soil (vent|pipe|stack)|waste pipe|hot (and|&) cold|cold water|water (supply|main|softener)|shower (tray|valve|mixer|enclosure|screen|cubicle)|basin|\bsinks?\b|\bwc\b|toilet|\bbath\b|\btaps?\b|thermostat|\bmvhr\b|\bhvac\b|air ?con|oil tank|\bflue\b|towel rail|macerator|stopcock|ventilation|\bips\b panel/],
  ['Specialist Works', /asbestos|damp[ -]proof(ing)?\b(?! membrane)|damp course injection|dpc injection|\binjection\b|tanking(?! board)|timber treatment|woodworm|dry rot|wet rot|fungicid|structural drying|dehumidif|knotweed|underpin|waterproof|cavity drain(age)? membrane|pest control|bat survey|lightning/],
  ['Structural Steel', /structural steel|steelwork|steel (beam|column|post|frame|portal|fire protection)|universal (beam|column)|\brsj\b|\bub\b \d|\buc\b \d|flitch|fabricated steel|steel goalpost|goalpost frame|metal deck/],
  ['Drainage & External Works', /drainage|drain run|\bdrains?\b|soakaway|manhole|inspection chamber|gull(y|ey)|sewer|septic|treatment plant|surface water|foul (water|connection)|below ground (drain|pipe)|paving|patio(?! door)|block pav|driveway|gravel|resin bound|tarmac|\bfenc|\bgates?\b|landscap|\bturf|planting|retaining wall|garden wall|decking|pergola|\bshed\b|external works|boundary wall|\bkerb|footpath|road (crossing|opening|reinstatement|construction)|line marking|car park|attenuation/],
  ['Groundworks', /excavat|foundation|footing|trench|hardcore|blinding|\bdpm\b|damp proof membrane|\bslab\b|oversite|\bfill\b|backfill|granular|type ?1|mot type|clause ?804|disposal|cart away|muck away|spoil|piling|\bpiles?\b|ground beam|radon|below dpc|beam (and|&) block|sub-?base|compaction|reduce(d)? level|\bdig\b|topsoil|land drain|sand bed|concrete (bed|base|pad|floor prep)|floor prep|earthwork|precast (concrete )?stair/],
  ['Roofing', /\broof(?! structure| carcass| timber| joist| truss)|rafter(?! feet)|purlin|ridge|\bhips?\b|valley|eaves|verge|slate|tile batten|counter batten|roof batten|sarking|roofing felt|\bfelt\b|breather membrane|flashing|lead (sheet|work|flash|valley)|\blead\b|velux|rooflight|roof light|skylight|fascia|soffit|gutter|downpipe|\brwp\b|hopper|chimney (repair|pot|cowl|flash|stack repair)|flat roof|\bepdm\b|\bgrp\b|single ply|torch-?on|dormer|firestone|sarnafil|abutment|mansafe|fall restraint/],
  ['Windows & Doors', /window|bifold|bi-fold|sliding (patio|door)|patio door|french door|external door|front door|composite door|garage door|entrance door|industrial door|sectional door|roller shutter|glazing|glazed screen|secondary glazing|\bsash\b|casement|curtain wall|shopfront|mastic|sealant|\bcills?\b|\bsills?\b|trickle vent|vent panel/],
  ['Cladding & Insulation', /cladding|\bclad\b|rainscreen|weatherboard|external wall insulation|\bewi\b|internal wall insulation|\biwi\b|loft insulation|insulation (top-?up|to loft|between|over|roll|quilt)|floor insulation|mineral wool|rockwool|ventilated cavity batten|breathable membrane walls|render on insulation/],
  ['Tiling', /tiling|tiled|\btile[ -](wall|floor)|(wall|floor|ceramic|porcelain|mosaic|quarry|metro|splashback|stone)[ -]tiles?\b|\btiles? to\b|large format|grout|\bwedi\b|tanking board|wet ?room board|porcelain|ceramic|mosaic/],
  ['Flooring & Screed', /\blvt\b|karndean|amtico|carpet|laminate floor|laminate$|vinyl|engineered (timber|wood|oak)|wood floor|hardwood floor|floor sand|sanding|underlay|threshold|floor finish|safety floor|resin floor|epoxy floor|\blino\b|floor covering|raised access floor/],
  ['Plastering & Drylining', /plaster|\bskim|render|drylin|dry lin|coving|cornice|\bceiling|partition|metal stud|gypsum|tape (and|&) joint|artex|\blath|monocouche|k-?rend|scratch coat|float(ed)? finish|dot (and|&) dab|beads?\b|celotex|thermal laminate|tb4020/],
  ['Carpentry & Joinery', /carpent|joiner|timber|\bstud|joist|rafter|truss|purlin|wall plate|sole plate|floor ?board|chipboard|plywood|\bosb\b|sheathing|skirting|architrave|\bdoors?\b|door ?set|ironmongery|staircase|\bstairs?\b|banister|balustrade|handrail|newel|boxing|fascia board|dado|picture rail|shelving|wardrobe|locker|\bbench|loft hatch|noggin|hanger|trap door|roof structure|roof carcass|first floor structure|floor structure|decking board|studwork|frame panel|cubicle|hpl panel/],
  ['Brickwork & Blockwork', /brick|block ?work|masonry|cavity (wall|tie|closer|tray|insulation|batt)|\bdpc\b|damp proof course|lintel|padstone|repoint|pointing|stone (repair|indent|clean|wall|work)|stonework|coping|chimney|wall tie|opening formation|form(ing)? (new )?opening|bed (and|&) point|\bpiers?\b|arch\b|corbel|air ?brick|weep vent|movement joint|render backing|builders'? work/],
  // Whole-package lumps that no single trade owns.
  ['General Building', /garage construction|extension shell|complete (build|construction)|whole house|make good/],
];

// Where the keyword ladder has nothing to say, the section the line sits in
// names the trade. Also the whole answer for unrecognised custom lines.
const SECTION_TRADE_RULES = [
  ['Preliminaries', /prelim|general (items|conditions)|management|site set/],
  ['Demolition & Strip-out', /demoli|strip|alteration|removal|enabling/],
  ['Groundworks', /substructure|groundwork|foundation|excavat|below ground/],
  ['Structural Steel', /steel/],
  ['Roofing', /\broof/],
  ['Windows & Doors', /window|external door|glaz|bifold/],
  ['Carpentry & Joinery', /internal door|ironmongery|joinery|carpentry|stair/],
  ['Plastering & Drylining', /internal finish|plaster|partition|ceiling|drylin|wall finish/],
  ['Tiling', /tiling/],
  ['Flooring & Screed', /floor finish|flooring|screed|floor covering/],
  ['Decorating', /decorat|paint/],
  ['Kitchen & Bathroom Fit-out', /kitchen|bathroom|fit-?out|sanitary|en-?suite|cloakroom|utility/],
  ['Plumbing & Heating', /mechanic|plumb|heat|hvac|ventilat|m&e|services/],
  ['Electrical', /electric/],
  ['Drainage & External Works', /external work|drainage|landscap|paving|patio|garden|driveway|fencing|boundary/],
  ['Fees & Provisional Sums', /provisional|prime cost|\bpc\b|fees/],
  ['Cladding & Insulation', /cladding|insulation/],
  ['Brickwork & Blockwork', /superstructure|external wall|masonry|brick|block|envelope|structure/],
];

function tradeText(s) {
  return String(s || '').toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * The trade package a priced line belongs to. Deterministic: key first, then
 * description, then section, then 'General Building'.
 */
function tradeForItem(item) {
  if (!item) return 'General Building';
  const key = tradeText(item.key);
  const desc = tradeText(item.description);
  const section = tradeText(item.section);
  for (const hay of [key, desc]) {
    if (!hay) continue;
    for (const [trade, re] of TRADE_RULES) {
      if (re.test(hay)) return trade;
    }
  }
  if (section) {
    for (const [trade, re] of SECTION_TRADE_RULES) {
      if (re.test(section)) return trade;
    }
  }
  return 'General Building';
}

/**
 * Per-trade markup map, cleaned: known trade names only (matched
 * case-insensitively), percentages clamped to 0-100. Unknown keys and
 * non-numeric values are dropped so a stale or hand-edited map can never
 * put a NaN into a bill.
 */
function normaliseTradeMarkup(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const byLower = {};
  for (const t of TRADES) byLower[t.toLowerCase()] = t;
  for (const [k, v] of Object.entries(raw)) {
    const trade = byLower[String(k || '').trim().toLowerCase()];
    if (!trade) continue;
    if (v === null || v === undefined || v === '') continue;
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    out[trade] = Math.max(0, Math.min(100, Math.round(n * 100) / 100));
  }
  return out;
}

// The standard elemental breakdown, in print order. `re` recognises the ways
// the model names each element; a title that matches nothing keeps its own
// (cleaned) name and prints where it arrived, after the last recognised
// section before it. Provisional sums always close the bill.
const CANONICAL_SECTIONS = [
  { name: 'Preliminaries & General',       re: /prelim|general (items|conditions|requirements)|site (setup|set-up|establishment)|welfare|site management/ },
  { name: 'Demolition & Alterations',      re: /demoli|strip[ -]?out|alteration|soft strip|enabling works|\bremovals?\b/ },
  { name: 'Substructure',                  re: /substructure|foundation|groundwork|excavat|below ground|below dpc/ },
  { name: 'Superstructure',                re: /superstructure|external wall|masonry|brickwork|blockwork|structural (frame|steel|work)|steelwork|\bframe\b|upper floor|\bstructure\b|walls? (and|&) (frame|structure)/ },
  { name: 'Roof',                          re: /\broof/ },
  { name: 'Windows & External Doors',      re: /window|external door|glazing|bifold|curtain wall/ },
  { name: 'Internal Doors & Ironmongery',  re: /internal door|ironmongery|door ?sets?/ },
  { name: 'Internal Finishes',             re: /internal finish|wall finish|ceiling finish|plaster|drylin|partition|ceiling|internal wall/ },
  { name: 'Floor Finishes',                re: /floor finish|flooring|screed|floor covering/ },
  { name: 'Decoration',                    re: /decorat|paint/ },
  { name: 'Kitchen',                       re: /kitchen/ },
  { name: 'Bathroom',                      re: /bathroom|en-?suite|sanitary|shower room|cloakroom|\bwc\b|wet ?room/ },
  { name: 'Mechanical & Plumbing',         re: /mechanical|plumb|heating|hvac|ventilation|\bm ?& ?e\b|\bservices\b/ },
  { name: 'Electrical',                    re: /electric/ },
  { name: 'External Works',                re: /external work|drainage|landscap|paving|patio|garden|driveway|fencing|boundary|site ?works|externals\b/ },
  { name: 'Provisional Sums',              re: /provisional|prime cost|\bpc sums?\b|contingenc/, last: true },
];
const CANONICAL_SECTION_NAMES = CANONICAL_SECTIONS.map((s) => s.name);

// "1. Substructure & Foundations" → "Substructure & Foundations";
// "SECTION 3 - ROOF" → "ROOF"; "A) Prelims:" → "Prelims".
function cleanSectionTitle(raw) {
  let t = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  // Leading numbering / lettering, possibly repeated ("1.   1. PRELIMINARIES").
  for (let i = 0; i < 3; i++) {
    const before = t;
    t = t.replace(/^(section|element|bill|part)\s*[0-9a-z]{1,3}\b\s*[.:)\-–—]*\s*/i, '');
    t = t.replace(/^[0-9]{1,2}(\.[0-9]{1,2})*\s*[.:)\-–—]*\s+/, '');
    t = t.replace(/^[0-9]{1,2}(\.[0-9]{1,2})*[.:)]\s*/, '');
    t = t.replace(/^[A-Z][.)]\s+/, '');
    if (t === before) break;
  }
  t = t.replace(/[\s.:;,\-–—]+$/, '').trim();
  return t;
}

function titleCaseIfShouting(t) {
  if (!t || t !== t.toUpperCase() || !/[A-Z]/.test(t)) return t;
  const small = new Set(['and', 'or', 'of', 'to', 'the', 'in', 'on', 'for', 'at', 'by', 'with']);
  return t.toLowerCase().split(' ').map((w, i) => {
    if (i > 0 && small.has(w)) return w;
    if (/^(m&e|pc|ps|dpc|dpm|wc|uk|ufh|hvac|mvhr|svp|rwp|lvt|ev|tv)$/.test(w)) return w.toUpperCase();
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join(' ');
}

/**
 * Canonical section for a raw model-emitted title. Returns
 * { name, rank, canonical } — rank is the print order (unknown titles get
 * null and are slotted by the caller), canonical says whether it matched.
 */
function canonicalSection(raw) {
  const cleaned = cleanSectionTitle(raw);
  const hay = cleaned.toLowerCase();
  if (hay) {
    for (let i = 0; i < CANONICAL_SECTIONS.length; i++) {
      const cs = CANONICAL_SECTIONS[i];
      if (cs.re.test(hay)) return { name: cs.name, rank: cs.last ? 1000 : i, canonical: true };
    }
  }
  return { name: titleCaseIfShouting(cleaned) || 'General', rank: null, canonical: false };
}

function canonicalSectionName(raw) {
  return canonicalSection(raw).name;
}

/**
 * Sort sections into the standard order. Recognised titles take their
 * canonical slot; an unrecognised title stays just after the last recognised
 * section that preceded it, so a room-by-room bill ("Hall & Stairs",
 * "Bedroom 2") keeps its own running order while still starting with the
 * prelims and ending with the provisional sums. Stable.
 */
function orderSections(sections) {
  let lastRank = -0.5;
  const ranked = (sections || []).map((sec, idx) => {
    const cs = canonicalSection(sec.name || sec.title || '');
    let rank;
    if (cs.canonical) { rank = cs.rank; if (rank < 1000) lastRank = rank; }
    else rank = lastRank + 0.5;
    return { sec, rank, idx };
  });
  ranked.sort((a, b) => (a.rank - b.rank) || (a.idx - b.idx));
  return ranked.map((r) => r.sec);
}


const BASE_RATES = {
  // Substructure
  'excavation_strip_foundation':        { rate: 75,   unit: 'm³',  labour: 0.75, materials: 0.25, description: 'Excavate strip foundations to engineer\'s design depth; remove excavated spoil to skip; trim sides and compact base; including earthwork support where required' },
  'concrete_strip_foundation':          { rate: 185,  unit: 'm³',  labour: 0.35, materials: 0.65, description: 'Concrete to strip foundations; grade C25/30; including A393 mesh reinforcement; placing, vibrating and levelling; in accordance with structural engineer\'s design' },
  'blockwork_below_dpc':                { rate: 68,   unit: 'm²',  labour: 0.55, materials: 0.45, description: 'Blockwork below DPC 140mm dense concrete block' },
  'dpc_polythene':                      { rate: 5.5,  unit: 'm',   labour: 0.50, materials: 0.50, description: 'DPC 450mm polythene, two courses, lapped' },
  'hardcore_fill':                      { rate: 14,   unit: 'm²',  labour: 0.40, materials: 0.60, description: 'Hardcore fill, compact & blind 200mm deep' },
  'concrete_slab_150mm':               { rate: 78,   unit: 'm²',  labour: 0.35, materials: 0.65, description: 'Reinforced concrete ground floor slab; 150mm thick; grade C25/30; including A393 mesh reinforcement; on DPM; power-floated finish; in accordance with structural engineer\'s specification' },
  'concrete_slab_100mm':               { rate: 50,   unit: 'm²',  labour: 0.35, materials: 0.65, description: 'Reinforced concrete ground floor slab; 100mm thick; grade C25/30; on DPM; power-floated finish' },
  'pir_insulation_under_slab':         { rate: 28,   unit: 'm²',  labour: 0.15, materials: 0.85, description: 'PIR insulation 150mm under slab Kingspan TP10' },
  'dpm_1200g':                         { rate: 4.5,  unit: 'm²',  labour: 0.20, materials: 0.80, description: 'DPM 1200g polythene lapped & turned up at edges' },
  // Masonry & frame
  'brick_outer_leaf':                  { rate: 82,   unit: 'm²',  labour: 0.55, materials: 0.45, description: 'Facing brick outer leaf; 102mm thick; frost-resistant clay facing bricks to match existing house; laid in stretcher bond with flush pointing; including all cut bricks, closers and forming reveals' },
  'cavity_insulation_eps':             { rate: 18,   unit: 'm²',  labour: 0.30, materials: 0.70, description: 'Cavity fully filled EPS insulation Superfill 34' },
  'blockwork_inner_leaf_100mm':        { rate: 42,   unit: 'm²',  labour: 0.55, materials: 0.45, description: 'Inner leaf 100mm Aircrete block 1400kg/m³ incl. mortar' },
  'cavity_wall_ties_ss':               { rate: 0.85, unit: 'Nr',  labour: 0.60, materials: 0.40, description: 'Cavity wall ties 250mm stainless steel' },
  'timber_sole_plate':                 { rate: 22,   unit: 'm',   labour: 0.60, materials: 0.40, description: 'Timber sole plate 150x75mm treated SW' },
  'cavity_closers':                    { rate: 14,   unit: 'm',   labour: 0.50, materials: 0.50, description: 'Cavity closers insulated proprietary uPVC at openings' },
  'stud_wall_plasterboard_both_faces': { rate: 65,   unit: 'm²',  labour: 0.55, materials: 0.45, description: 'Timber stud wall 150mm studs plasterboard both faces' },
  'steel_lintels_catnic':              { rate: 75,   unit: 'Nr',  labour: 0.50, materials: 0.50, description: 'Steel lintels Catnic supply & fix' },
  'steel_lintels_bespoke':             { rate: 1850, unit: 'Item',labour: 0.50, materials: 0.50, description: 'Steel lintels bespoke to engineer design supply & fix' },
  // Roof
  'attic_trusses_prefab':              { rate: 12000,unit: 'Item',labour: 0.40, materials: 0.60, description: 'Prefabricated attic/room-in-roof truss system delivered and craned into position' },
  'roof_structure_cut_timber':         { rate: 55,   unit: 'm²',  labour: 0.65, materials: 0.35, description: 'Roof structure cut timber rafters at 400mm c/c' },
  'osb_sarking':                       { rate: 22,   unit: 'm²',  labour: 0.40, materials: 0.60, description: '18mm OSB3 structural roof decking fixed to truss top chord' },
  'breather_membrane':                 { rate: 8,    unit: 'm²',  labour: 0.30, materials: 0.70, description: 'Breathable roofing felt/membrane Klober Permo Ultra or equal' },
  'tile_battens':                      { rate: 12,   unit: 'm²',  labour: 0.55, materials: 0.45, description: '50x25mm tanalised counter-battens and tile battens' },
  'roof_tiles_interlocking':           { rate: 68,   unit: 'm²',  labour: 0.45, materials: 0.55, description: 'Concrete interlocking roof tiles to match existing incl. ridge verge hip' },
  'box_gutter_lead_lined':             { rate: 185,  unit: 'm',   labour: 0.55, materials: 0.45, description: 'Box gutter 100mm wide internal lead-lined to 1:60 fall' },
  'fascia_soffit_guttering':           { rate: 45,   unit: 'm',   labour: 0.50, materials: 0.50, description: 'Soffit and fascia boarding 150mm uPVC with gutter and fittings' },
  'lead_flashing_code4':               { rate: 95,   unit: 'm',   labour: 0.55, materials: 0.45, description: 'Lead Code 4 soaker and step flashings at abutment' },
  'roof_insulation_mineral_wool':      { rate: 82,   unit: 'm²',  labour: 0.40, materials: 0.60, description: 'Roof insulation 100mm Kingspan Thermaroof TR27 between and over rafters' },
  'velux_skylight_780x980':            { rate: 1450, unit: 'Nr',  labour: 0.50, materials: 0.50, description: 'Velux GGL 780x980mm centre-pivot roof window incl. flashings' },
  'velux_skylight_940x1178':           { rate: 1450, unit: 'Nr',  labour: 0.50, materials: 0.50, description: 'Velux GGL 940x1178mm standard centre-pivot roof window incl. flashings' },
  'velux_skylight_940x978':            { rate: 1250, unit: 'Nr',  labour: 0.50, materials: 0.50, description: 'Velux GGL 940x978mm centre-pivot roof window incl. flashings' },
  'velux_balcony_940x2520':            { rate: 4200, unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'Velux CVP/GEL PKN19 940x2520mm balcony-style roof window incl. flashings' },
  // Cladding
  'timber_cladding_accoya':            { rate: 145,  unit: 'm²',  labour: 0.50, materials: 0.50, description: 'Accoya/Siberian Larch vertical cladding factory pre-treated' },
  'ventilated_cavity_battens':         { rate: 9.5,  unit: 'm²',  labour: 0.55, materials: 0.45, description: 'Ventilated cavity battens behind cladding' },
  'close_boarded_fence_1800':          { rate: 95,   unit: 'm',   labour: 0.55, materials: 0.45, description: '1.8m high close-boarded timber fence incl. posts rails gravel boards' },
  'external_decorations_stain':        { rate: 12,   unit: 'm²',  labour: 0.80, materials: 0.20, description: 'Microporous stain 2-coat system to all exposed timber' },
  // Windows & doors — SIZE-BASED PRICING
  'bifold_door_aluminium_small':       { rate: 2500, unit: 'Nr',  labour: 0.30, materials: 0.70, description: 'Aluminium bi-fold door small (up to 2m wide, 2 panels) thermally broken double glazed' },
  'bifold_door_aluminium':             { rate: 3200, unit: 'Nr',  labour: 0.30, materials: 0.70, description: 'Aluminium bi-fold door medium (2-3m wide, 3 panels) thermally broken double glazed' },
  'bifold_door_aluminium_large':       { rate: 4500, unit: 'Nr',  labour: 0.30, materials: 0.70, description: 'Aluminium bi-fold door large (3-4m+ wide, 4-5 panels) thermally broken double glazed' },
  'composite_external_door':           { rate: 1250, unit: 'Nr',  labour: 0.35, materials: 0.65, description: 'Composite external door solid timber/GRP incl. frame threshold ironmongery' },
  'composite_external_door_std':       { rate: 1100, unit: 'Nr',  labour: 0.35, materials: 0.65, description: 'Composite external door standard incl. frame ironmongery' },
  'upvc_window_small':                 { rate: 350,  unit: 'Nr',  labour: 0.35, materials: 0.65, description: 'UPVC window small (up to 600x900mm) double glazed trickle vent' },
  'upvc_window_standard':              { rate: 450,  unit: 'Nr',  labour: 0.35, materials: 0.65, description: 'UPVC window standard (up to 1200x1200mm) double glazed trickle vent' },
  'upvc_window_large':                 { rate: 580,  unit: 'Nr',  labour: 0.35, materials: 0.65, description: 'UPVC window large (over 1200mm wide) double glazed trickle vent' },
  'window_obscure_small':              { rate: 380,  unit: 'Nr',  labour: 0.35, materials: 0.65, description: 'Window obscure small (up to 600x900mm) double glazed UPVC' },
  'window_obscure_standard':           { rate: 520,  unit: 'Nr',  labour: 0.35, materials: 0.65, description: 'Window obscure standard double glazed UPVC/aluminium trickle vent' },
  'window_bespoke_narrow':             { rate: 650,  unit: 'Nr',  labour: 0.35, materials: 0.65, description: 'Narrow bespoke double glazed window trickle vent' },
  'vent_panel_obscure':                { rate: 380,  unit: 'Nr',  labour: 0.35, materials: 0.65, description: 'Vent panel obscure glazed fixed or opening' },
  'mastic_sealant_allowance':          { rate: 12,   unit: 'm',   labour: 0.70, materials: 0.30, description: 'Mastic sealant around window/door frames inside and outside' },
  'motorised_rooflight':               { rate: 1200, unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'UPVC motorised rooflight bespoke incl. surround' },
  // Internal finishes
  'plasterboard_skim_walls':           { rate: 32,   unit: 'm²',  labour: 0.65, materials: 0.35, description: '15mm plasterboard & 3mm skim to walls taped & filled' },
  'metal_stud_partition':              { rate: 58,   unit: 'm²',  labour: 0.65, materials: 0.35, description: 'Metal stud 70mm partition plasterboard both faces skim' },
  'wedi_wetroom_board':                { rate: 48,   unit: 'm²',  labour: 0.55, materials: 0.45, description: 'Wedi board wetroom boards to shower enclosure walls' },
  'plasterboard_ceilings':             { rate: 28,   unit: 'm²',  labour: 0.65, materials: 0.35, description: '12.5mm plasterboard ceilings taped filled & skimmed' },
  'screed_ufh_75mm':                   { rate: 85,   unit: 'm²',  labour: 0.55, materials: 0.45, description: '75mm screed with UFH on 30mm perimeter insulation strip' },
  'screed_sand_cement_75mm':           { rate: 42,   unit: 'm²',  labour: 0.60, materials: 0.40, description: '75mm sand:cement screed finished to receive floor finish' },
  'internal_door_painted_solid_core':  { rate: 380,  unit: 'Nr',  labour: 0.55, materials: 0.45, description: 'Internal door 762x2040mm painted solid core incl. lining architrave ironmongery' },
  'internal_door_glazed':              { rate: 480,  unit: 'Nr',  labour: 0.50, materials: 0.50, description: 'Internal glazed timber door incl. lining architrave ironmongery' },
  'skirting_mdf_95mm':                 { rate: 18,   unit: 'm',   labour: 0.65, materials: 0.35, description: 'Skirting boards 95mm MDF ogee profile incl. angles & fixings' },
  'internal_decorations':              { rate: 8.5,  unit: 'm²',  labour: 0.85, materials: 0.15, description: 'Internal decorations walls & ceilings 2 coats emulsion woodwork gloss' },
  // Floor finishes
  'lvt_flooring_karndean':             { rate: 42,   unit: 'm²',  labour: 0.40, materials: 0.60, description: 'LVT flooring Karndean or equal incl. adhesive & trim' },
  'floor_tile_600x600':                { rate: 65,   unit: 'm²',  labour: 0.50, materials: 0.50, description: 'Floor tile 600x600mm slip-rated incl. adhesive & grout' },
  'vinyl_safety_floor':                { rate: 38,   unit: 'm²',  labour: 0.40, materials: 0.60, description: 'Vinyl safety floor Polyflor or equal incl. adhesive & coved skirting' },
  'shower_tray_900x900':               { rate: 580,  unit: 'Nr',  labour: 0.60, materials: 0.40, description: 'Shower tray 900x900mm low-profile incl. waste trap & connections' },
  // Drainage & plumbing
  'svp_connection_110mm':              { rate: 850,  unit: 'Item',labour: 0.70, materials: 0.30, description: 'SVP connection 110mm UPVC incl. soil branch fittings access door roof termination' },
  'foul_drainage_connection':          { rate: 145,  unit: 'm',   labour: 0.65, materials: 0.35, description: 'Foul drainage connection to existing sewer incl. inspection chamber' },
  'rainwater_downpipe_relocation':     { rate: 380,  unit: 'Item',labour: 0.70, materials: 0.30, description: 'Rainwater downpipe relocation 68mm UPVC incl. offset/shoes' },
  'rwp_outlet_hopper':                 { rate: 320,  unit: 'Item',labour: 0.65, materials: 0.35, description: 'Box gutter RWP outlet 68mm hopper & downpipe to gully' },
  'first_fix_plumbing':                { rate: 1250, unit: 'Item',labour: 0.70, materials: 0.30, description: 'First fix plumbing hot & cold supply incl. isolation valves' },
  'second_fix_plumbing':               { rate: 650,  unit: 'Item',labour: 0.80, materials: 0.20, description: 'Second fix plumbing shower basin WC utility connection' },
  'ufh_manifold_kitchen':              { rate: 1400, unit: 'Item',labour: 0.55, materials: 0.45, description: 'UFH manifold and pipe circuit connection to existing boiler' },
  // Electrical — price per circuit/zone, NOT per socket
  'consumer_unit_upgrade':             { rate: 3200, unit: 'Item',labour: 0.60, materials: 0.40, description: 'Extend consumer unit / new circuits from existing CU incl. RCBO' },
  'lighting_installation':             { rate: 1800, unit: 'Item',labour: 0.65, materials: 0.35, description: 'Lighting installation complete circuit incl. downlighters/pendants wiring' },
  'power_sockets_circuit':             { rate: 1400, unit: 'Item',labour: 0.65, materials: 0.35, description: 'Power sockets circuit incl. double sockets, USB, outdoor if required' },
  'first_fix_electrical':              { rate: 1350, unit: 'Item',labour: 0.80, materials: 0.20, description: 'First fix wiring power & lighting circuits extract fans USB sockets' },
  'second_fix_electrical':             { rate: 850,  unit: 'Item',labour: 0.75, materials: 0.25, description: 'Second fix electrical sockets light switches pendant/downlights' },
  'extract_fans':                      { rate: 320,  unit: 'Nr',  labour: 0.65, materials: 0.35, description: 'Extract fans humidity sensor Vent Axia or equal' },
  'smoke_heat_detection':              { rate: 850,  unit: 'Item',labour: 0.65, materials: 0.35, description: 'Smoke/heat/CO detection Grade D LD2 linked detectors to Building Regs' },
  'ev_charge_point_ducting':           { rate: 250,  unit: 'Item',labour: 0.80, materials: 0.20, description: 'EV charge point ducting and draw wire' },
  'electrical_testing_certificate':    { rate: 350,  unit: 'Item',labour: 1.00, materials: 0.00, description: 'Testing inspection & NICEIC certificate' },
  // Heating & plumbing — lump sums per zone
  'heating_extension':                 { rate: 4200, unit: 'Item',labour: 0.55, materials: 0.45, description: 'Extend existing central heating to new extension incl. radiators pipework controls' },
  'ensuite_sanitary_plumbing':         { rate: 3800, unit: 'Item',labour: 0.55, materials: 0.45, description: 'En-suite sanitary fittings and connections WC basin shower waste' },
  'utility_plumbing':                  { rate: 2500, unit: 'Item',labour: 0.55, materials: 0.45, description: 'Utility room plumbing provisions washing machine hot/cold waste' },
  // Staircase
  'staircase':                         { rate: 4800, unit: 'Nr',  labour: 0.55, materials: 0.45, description: 'New timber staircase ground to first floor complete with newels balusters handrail' },
  // stair_opening_formation lives further down at 850/Nr. It was declared here too, at
  // 750/Item, but a duplicate key in an object literal is simply overwritten — this copy
  // never took effect, and editing it would have had no result. Removed to leave one
  // definition. 'Nr' is also the unit the qty cap in crossValidateQuantities assumes.
  // Demolition detail
  'strip_out_existing_roof':           { rate: 2200, unit: 'Item',labour: 0.90, materials: 0.10, description: 'Strip out existing garage/building roof covering rafters and dispose' },
  'demolish_existing_walls':           { rate: 2800, unit: 'Item',labour: 0.90, materials: 0.10, description: 'Demolish existing masonry/block walls and dispose of rubble' },
  'break_out_existing_slab':           { rate: 85,   unit: 'm²',  labour: 0.85, materials: 0.15, description: 'Break out existing concrete floor slab and dispose' },
  'cut_back_existing_finishes':        { rate: 1400, unit: 'Item',labour: 0.85, materials: 0.15, description: 'Cut back existing house wall finishes at interface with new extension' },
  'existing_wall_interface':           { rate: 1300, unit: 'Item',labour: 0.70, materials: 0.30, description: 'Existing house wall interface works: block up old garage opening, make good' },
  // Drainage
  'foul_drainage_110mm':               { rate: 2800, unit: 'Item',labour: 0.55, materials: 0.45, description: 'New 110mm foul drainage connection from extension to existing system' },
  'rainwater_drainage':                { rate: 1200, unit: 'Item',labour: 0.55, materials: 0.45, description: 'New rainwater drainage 112mm uPVC gutters and downpipes to ground' },
  'surface_water_drainage':            { rate: 65,   unit: 'm',   labour: 0.55, materials: 0.45, description: 'Surface water ground drainage around extension perimeter' },
  // Floor finishes (additional)
  'lvt_flooring_luxury':               { rate: 55,   unit: 'm²',  labour: 0.40, materials: 0.60, description: 'LVT luxury vinyl tile supply and lay Amtico/Karndean' },
  'ceramic_wall_tiles_ensuite':        { rate: 72,   unit: 'm²',  labour: 0.50, materials: 0.50, description: 'Ceramic/porcelain wall tiles to en-suite/bathroom incl. adhesive grout' },
  // Fire-rated board
  'plasterboard_fire_rated':           { rate: 52,   unit: 'm²',  labour: 0.60, materials: 0.40, description: 'Two layers 12.5mm fire-rated plasterboard to underside of staircase/party wall' },
  'plasterboard_moisture_resistant':   { rate: 42,   unit: 'm²',  labour: 0.60, materials: 0.40, description: '12.5mm moisture-resistant plasterboard to utility and wet areas' },
  // Structural steelwork & misc
  'custom_structural_steelwork':       { rate: 3500, unit: 'Item',labour: 0.50, materials: 0.50, description: 'Structural steelwork supply & fix UBs, SHS columns, base plates, bolts' },
  'structural_steelwork':              { rate: 3500, unit: 'Item',labour: 0.50, materials: 0.50, description: 'Structural steelwork supply & fix UBs, SHS columns, base plates, bolts' },
  'structural_steel_beam':             { rate: 450,  unit: 'm',   labour: 0.45, materials: 0.55, description: 'Structural steel beam UB section supply, fabricate, paint & fix' },
  'steel_beam_universal':              { rate: 450,  unit: 'm',   labour: 0.45, materials: 0.55, description: 'Universal beam supply, fabricate, paint & fix to structural engineer spec' },
  'radon_sump':                        { rate: 650,  unit: 'Nr',  labour: 0.65, materials: 0.35, description: 'Radon sump with passive ventilation pipe to ridge level' },
  'radon_barrier':                     { rate: 18,   unit: 'm²',  labour: 0.50, materials: 0.50, description: 'Radon barrier membrane lapped and sealed to DPM' },
  'garage_construction':               { rate: 15000,unit: 'Item', labour: 0.55, materials: 0.45, description: 'Detached single garage construction complete incl. foundations, walls, roof, door' },
  'custom_velux_940x1178':             { rate: 1850, unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'Velux roof window 940x1178mm double glazed incl. flashings' },
  'custom_velux_balcony':              { rate: 3800, unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'Velux Cabrio balcony window system double glazed incl. flashings' },
  'custom_chipboard_first_floor':      { rate: 28,   unit: 'm²', labour: 0.45, materials: 0.55, description: '22mm moisture-resistant P5 chipboard flooring to joists' },
  'chipboard_flooring':                { rate: 28,   unit: 'm²', labour: 0.45, materials: 0.55, description: '22mm moisture-resistant P5 chipboard flooring to joists' },
  'custom_staircase':                  { rate: 4800, unit: 'Nr',  labour: 0.55, materials: 0.45, description: 'Timber staircase with newels, balusters, handrail, trimming' },
  'custom_garage_demolition':          { rate: 3500, unit: 'Item',labour: 0.80, materials: 0.20, description: 'Demolish existing garage structure, cart away debris, make good' },
  'garage_demolition':                 { rate: 3500, unit: 'Item',labour: 0.80, materials: 0.20, description: 'Demolish existing garage structure, cart away debris, make good' },
  'custom_external_render':            { rate: 55,   unit: 'm²', labour: 0.65, materials: 0.35, description: 'External render two-coat system on mesh carrier, smooth finish' },
  'external_render':                   { rate: 55,   unit: 'm²', labour: 0.65, materials: 0.35, description: 'External render two-coat system on mesh carrier, smooth finish' },
  'custom_air_source_heat_pump':       { rate: 9500, unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'Air source heat pump supply & install incl. controls & MCS certification' },
  'air_source_heat_pump':              { rate: 9500, unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'Air source heat pump supply & install incl. controls & MCS certification' },
  // ============================================
  // REFURBISHMENT / HERITAGE / RENOVATION RATES
  // ============================================
  // Strip-out & demolition
  'strip_out_general':                 { rate: 18,   unit: 'm²',  labour: 0.85, materials: 0.15, description: 'General strip out of existing finishes, fixtures and fittings' },
  'strip_out_kitchen':                 { rate: 450,  unit: 'Nr',  labour: 0.90, materials: 0.10, description: 'Strip out existing kitchen units, worktops, appliances and dispose' },
  'strip_out_bathroom':                { rate: 350,  unit: 'Nr',  labour: 0.90, materials: 0.10, description: 'Strip out existing bathroom suite, tiling and dispose' },
  'strip_out_heating':                 { rate: 750,  unit: 'Item',labour: 0.90, materials: 0.10, description: 'Strip out existing heating system incl. boiler, radiators, pipework' },
  'strip_out_electrics':               { rate: 450,  unit: 'Item',labour: 0.90, materials: 0.10, description: 'Strip out existing electrical installation and dispose' },
  'strip_out_flooring':                { rate: 8,    unit: 'm²',  labour: 0.90, materials: 0.10, description: 'Strip out existing floor finishes and dispose' },
  'strip_out_plaster':                 { rate: 12,   unit: 'm²',  labour: 0.90, materials: 0.10, description: 'Hack off existing plaster to walls, cart away' },
  'strip_out_ceiling':                 { rate: 10,   unit: 'm²',  labour: 0.90, materials: 0.10, description: 'Strip out existing ceiling, lath and plaster or plasterboard' },
  'soft_strip_room':                   { rate: 350,  unit: 'Nr',  labour: 0.90, materials: 0.10, description: 'Soft strip single room - remove fittings, fixtures, finishes' },
  'strip_out_skirting_architrave':      { rate: 320,  unit: 'Nr',  labour: 0.90, materials: 0.10, description: 'Strip out skirting boards, architraves and coving to room; remove from site and dispose' },
  'structural_drying':                  { rate: 3500, unit: 'Item',labour: 0.70, materials: 0.30, description: 'Structural drying programme; industrial dehumidifiers and monitoring; provisional sum' },
  'dehumidifier_hire':                  { rate: 150,  unit: 'Nr',  labour: 0.30, materials: 0.70, description: 'Industrial dehumidifier hire per week including power' },
  'fungicidal_treatment':               { rate: 275,  unit: 'Item',labour: 0.70, materials: 0.30, description: 'Apply fungicidal sterilising solution and timber preservative to all remaining timbers; provide written guarantee' },
  'bathroom_suite_remove_refit':        { rate: 770,  unit: 'Nr',  labour: 0.85, materials: 0.15, description: 'Carefully remove existing bathroom suite; protect and store; re-install on completion of floor and wall works; all trades, plumbing and connections included' },
  'concrete_floor_prep_dpm':            { rate: 530,  unit: 'Nr',  labour: 0.65, materials: 0.35, description: 'Concrete floor preparation; apply 2-part epoxy liquid DPM; supply and lay latex levelling screed; leave ready for floor covering' },
  'ceiling_insulation_plasterboard':    { rate: 525,  unit: 'Nr',  labour: 0.60, materials: 0.40, description: '100mm Rockwool insulation between existing ceiling joists; 12.5mm plasterboard screwed to joists; scrim and fill joints; 3mm skim coat; all trims, beads and angles' },
  // Heritage masonry & lime
  'lime_mortar_repointing':            { rate: 85,   unit: 'm²',  labour: 0.75, materials: 0.25, description: 'Rake out and repoint in NHL 3.5 lime mortar to match existing' },
  'lime_plaster_walls':                { rate: 48,   unit: 'm²',  labour: 0.65, materials: 0.35, description: 'Three-coat lime plaster to walls incl. scratch, float and set' },
  'lime_render_external':              { rate: 65,   unit: 'm²',  labour: 0.65, materials: 0.35, description: 'External lime render two-coat NHL 3.5 on mesh carrier' },
  'stone_repair_indent':               { rate: 125,  unit: 'Nr',  labour: 0.65, materials: 0.35, description: 'Cut out and replace damaged stone indent to match existing' },
  'stone_cleaning':                    { rate: 35,   unit: 'm²',  labour: 0.80, materials: 0.20, description: 'Stone cleaning DOFF/TORC system to remove soiling' },
  'brick_repair_stitch':               { rate: 95,   unit: 'm',   labour: 0.70, materials: 0.30, description: 'Crack stitching to masonry walls with helical bars and resin' },
  'wall_tie_replacement':              { rate: 22,   unit: 'Nr',  labour: 0.65, materials: 0.35, description: 'Remedial wall tie replacement stainless steel mechanical fix' },
  'dpc_injection':                     { rate: 45,   unit: 'm',   labour: 0.60, materials: 0.40, description: 'Injection DPC silicone-based with chemical injection' },
  // Heritage roofing
  'natural_slate_roofing':             { rate: 95,   unit: 'm²',  labour: 0.50, materials: 0.50, description: 'Natural slate roofing Welsh/Spanish on battens incl. fittings' },
  'clay_tile_roofing':                 { rate: 78,   unit: 'm²',  labour: 0.50, materials: 0.50, description: 'Clay plain tile roofing on battens incl. ridge, hip, valley' },
  'lead_sheet_roofing':                { rate: 175,  unit: 'm²',  labour: 0.55, materials: 0.45, description: 'Lead sheet roofing Code 5 on boarding incl. rolls and drips' },
  'lead_flashing_code5':               { rate: 110,  unit: 'm',   labour: 0.55, materials: 0.45, description: 'Lead flashing Code 5 at abutments lapped soaked and pointed' },
  'flat_roof_felt':                    { rate: 65,   unit: 'm²',  labour: 0.55, materials: 0.45, description: 'Built-up felt flat roof three-layer system on insulation' },
  'flat_roof_single_ply':              { rate: 85,   unit: 'm²',  labour: 0.50, materials: 0.50, description: 'Single-ply membrane flat roof (EPDM/TPO) on insulation' },
  'chimney_repair':                    { rate: 2500, unit: 'Nr',  labour: 0.70, materials: 0.30, description: 'Chimney repair incl. repoint, reflash, replace pot and cowl' },
  'chimney_rebuild':                   { rate: 4500, unit: 'Nr',  labour: 0.60, materials: 0.40, description: 'Rebuild chimney stack above roof level incl. pots flaunching' },
  // Heritage rainwater goods
  'cast_iron_guttering':               { rate: 85,   unit: 'm',   labour: 0.50, materials: 0.50, description: 'Cast iron half-round gutter 100mm with brackets and fittings' },
  'cast_iron_downpipe':                { rate: 75,   unit: 'm',   labour: 0.50, materials: 0.50, description: 'Cast iron circular downpipe 75mm with holderbats and shoe' },
  'cast_iron_hopper':                  { rate: 120,  unit: 'Nr',  labour: 0.45, materials: 0.55, description: 'Cast iron hopper head ogee pattern' },
  'aluminium_guttering':               { rate: 55,   unit: 'm',   labour: 0.50, materials: 0.50, description: 'Aluminium half-round gutter with brackets and fittings' },
  // Heritage windows & doors
  'sash_window_overhaul':              { rate: 650,  unit: 'Nr',  labour: 0.80, materials: 0.20, description: 'Overhaul existing timber sash window draught strip rebalance' },
  'sash_window_replacement':           { rate: 1800, unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'Purpose-made timber sliding sash window double glazed to match existing' },
  'secondary_glazing':                 { rate: 450,  unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'Secondary glazing unit hinged or sliding to existing window' },
  'timber_casement_window':            { rate: 950,  unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'Timber casement window purpose-made double glazed' },
  'timber_door_refurbish':             { rate: 350,  unit: 'Nr',  labour: 0.80, materials: 0.20, description: 'Refurbish existing timber door strip back, repair, redecorate' },
  'heritage_front_door':               { rate: 2200, unit: 'Nr',  labour: 0.35, materials: 0.65, description: 'Purpose-made hardwood front door panelled with ironmongery' },
  // Damp & timber treatment
  'damp_proofing_tanking':             { rate: 75,   unit: 'm²',  labour: 0.60, materials: 0.40, description: 'Damp proofing tanking slurry system two-coat' },
  'timber_treatment_spray':            { rate: 12,   unit: 'm²',  labour: 0.70, materials: 0.30, description: 'Timber treatment spray application insecticide/fungicide' },
  'timber_repair_splice':              { rate: 185,  unit: 'Nr',  labour: 0.70, materials: 0.30, description: 'Timber splice repair to joist/rafter with resin and bolts' },
  'joist_replacement':                 { rate: 45,   unit: 'm',   labour: 0.65, materials: 0.35, description: 'Replace timber floor joist treated softwood incl. hangers' },
  'floorboard_replacement':            { rate: 35,   unit: 'm²',  labour: 0.55, materials: 0.45, description: 'Replace floorboards 22mm T&G softwood to match existing' },
  'floor_sanding_lacquer':             { rate: 28,   unit: 'm²',  labour: 0.75, materials: 0.25, description: 'Sand and lacquer existing timber floor 3 coats polyurethane' },
  // Heating (gas/oil systems, not just ASHP)
  'gas_boiler_combi':                  { rate: 3200, unit: 'Nr',  labour: 0.45, materials: 0.55, description: 'Gas combi boiler supply and install incl. flue and controls' },
  'gas_boiler_system':                 { rate: 3800, unit: 'Nr',  labour: 0.45, materials: 0.55, description: 'Gas system boiler supply and install incl. flue and controls' },
  'oil_boiler':                        { rate: 4500, unit: 'Nr',  labour: 0.45, materials: 0.55, description: 'Oil-fired boiler supply and install incl. flue and controls' },
  'hot_water_cylinder':                { rate: 1200, unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'Unvented hot water cylinder 210L supply and install' },
  'radiator_single_panel':             { rate: 280,  unit: 'Nr',  labour: 0.45, materials: 0.55, description: 'Single panel radiator supply fix and connect' },
  'radiator_double_panel':             { rate: 380,  unit: 'Nr',  labour: 0.45, materials: 0.55, description: 'Double panel radiator supply fix and connect' },
  'radiator_column_cast':              { rate: 650,  unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'Column/cast iron style radiator supply fix and connect' },
  'heating_pipework_first_fix':        { rate: 35,   unit: 'm',   labour: 0.65, materials: 0.35, description: 'Heating pipework first fix copper 15-22mm incl. fittings' },
  'heating_controls_upgrade':          { rate: 450,  unit: 'Item',labour: 0.50, materials: 0.50, description: 'Heating controls upgrade programmer room stat TRVs' },
  'gas_supply_meter':                  { rate: 850,  unit: 'Item',labour: 0.60, materials: 0.40, description: 'Gas supply and meter relocation/new connection' },
  // Full electrical rewire
  'full_electrical_rewire':            { rate: 85,   unit: 'm²',  labour: 0.75, materials: 0.25, description: 'Full electrical rewire per m² floor area incl. consumer unit' },
  'electrical_rewire_room':            { rate: 850,  unit: 'Nr',  labour: 0.75, materials: 0.25, description: 'Electrical rewire single room ring main lighting and sockets' },
  'fire_alarm_system':                 { rate: 1200, unit: 'Item',labour: 0.60, materials: 0.40, description: 'Fire alarm system Grade D LD2 linked smoke and heat detectors' },
  'intruder_alarm':                    { rate: 1500, unit: 'Item',labour: 0.55, materials: 0.45, description: 'Intruder alarm system wireless with keypad and sensors' },
  'tv_data_cabling':                   { rate: 150,  unit: 'Nr',  labour: 0.65, materials: 0.35, description: 'TV/data point cat6 cable with faceplate' },
  'external_lighting':                 { rate: 250,  unit: 'Nr',  labour: 0.55, materials: 0.45, description: 'External light fitting LED with PIR and wiring' },
  // Decoration (refurbishment detail)
  'mist_coat':                         { rate: 4,    unit: 'm²',  labour: 0.85, materials: 0.15, description: 'Mist coat to new plaster (diluted emulsion)' },
  'emulsion_walls_2coat':              { rate: 6.5,  unit: 'm²',  labour: 0.85, materials: 0.15, description: 'Two coats emulsion paint to prepared walls' },
  'emulsion_ceiling':                  { rate: 7,    unit: 'm²',  labour: 0.85, materials: 0.15, description: 'Two coats emulsion paint to ceiling' },
  'gloss_woodwork':                    { rate: 12,   unit: 'm²',  labour: 0.85, materials: 0.15, description: 'Gloss paint to woodwork undercoat and gloss' },
  // Surface-by-surface decoration (chartered-bill granularity: walls/ceilings
  // use the emulsion keys above; these split the joinery so each surface bills
  // on its natural unit instead of a single woodwork m² catch-all). Mutually
  // exclusive with gloss_woodwork — see the decoration conflict rules.
  'decorate_skirting':                 { rate: 4,    unit: 'm',   labour: 0.88, materials: 0.12, description: 'Decorate skirting — prepare, fill, undercoat & 2 top coats' },
  'decorate_architrave':               { rate: 3.5,  unit: 'm',   labour: 0.88, materials: 0.12, description: 'Decorate architraves & door frames — prepare, undercoat & 2 top coats' },
  'decorate_door':                     { rate: 60,   unit: 'Nr',  labour: 0.85, materials: 0.15, description: 'Decorate door both sides — knot, stop, prime, fill, 2 undercoats & 2 top coats' },
  'decorate_window_timber':            { rate: 48,   unit: 'Nr',  labour: 0.85, materials: 0.15, description: 'Decorate timber window frame & board — prepare & eggshell finish' },
  'decorate_staircase':                { rate: 480,  unit: 'Item',labour: 0.85, materials: 0.15, description: 'Decorate staircase — strings, treads, risers, newels, spindles, hand & base rails' },
  'decorate_joinery_sundry':           { rate: 150,  unit: 'Item',labour: 0.85, materials: 0.15, description: 'Decorate sundry joinery — picture/dado rails, internal cupboards, panelling where present' },
  'external_masonry_paint':            { rate: 9,    unit: 'm²',  labour: 0.80, materials: 0.20, description: 'External masonry paint two coats Sandtex or equal' },
  'wallpaper_strip_repaper':           { rate: 18,   unit: 'm²',  labour: 0.75, materials: 0.25, description: 'Strip existing wallpaper and repaper lining paper and finish' },
  // Floor finishes (additional refurb types)
  'carpet_supply_fit':                 { rate: 28,   unit: 'm²',  labour: 0.35, materials: 0.65, description: 'Carpet supply and fit 80/20 wool twist with underlay and grippers' },
  'engineered_timber_floor':           { rate: 55,   unit: 'm²',  labour: 0.40, materials: 0.60, description: 'Engineered timber flooring supply and lay incl. underlay and trims' },
  'tile_wall_ceramic':                 { rate: 55,   unit: 'm²',  labour: 0.50, materials: 0.50, description: 'Wall tiling ceramic 200x300mm incl. adhesive and grout' },
  'tile_wall_large_format':            { rate: 72,   unit: 'm²',  labour: 0.50, materials: 0.50, description: 'Wall tiling large format 600x300mm incl. adhesive and grout' },
  // Bathroom & kitchen fit-out
  'kitchen_fitout_mid':                { rate: 8500, unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'Kitchen fit-out mid range units worktop splashback sink and tap' },
  'kitchen_fitout_high':               { rate: 15000,unit: 'Nr',  labour: 0.35, materials: 0.65, description: 'Kitchen fit-out high spec units stone worktop integrated appliances' },
  'bathroom_fitout_mid':               { rate: 5500, unit: 'Nr',  labour: 0.45, materials: 0.55, description: 'Bathroom fit-out mid range bath/shower WC basin tiling' },
  'bathroom_fitout_high':              { rate: 8500, unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'Bathroom fit-out high spec sanitaryware brassware tiling' },
  'wc_cloakroom_fitout':               { rate: 2800, unit: 'Nr',  labour: 0.50, materials: 0.50, description: 'WC/cloakroom fit-out WC basin tiling vanity' },
  'shower_room_fitout':                { rate: 4200, unit: 'Nr',  labour: 0.45, materials: 0.55, description: 'Shower room fit-out shower enclosure tray basin WC tiling' },
  // External works
  'paving_slabs':                      { rate: 65,   unit: 'm²',  labour: 0.55, materials: 0.45, description: 'Concrete paving slabs 600x600mm on mortar bed' },
  'block_paving':                      { rate: 85,   unit: 'm²',  labour: 0.55, materials: 0.45, description: 'Block paving 200x100mm on sand bed incl. edging' },
  'tarmac_driveway':                   { rate: 55,   unit: 'm²',  labour: 0.50, materials: 0.50, description: 'Tarmac driveway base and wearing course on sub-base' },
  'gravel_driveway':                   { rate: 25,   unit: 'm²',  labour: 0.45, materials: 0.55, description: 'Gravel driveway 50mm deep on geotextile membrane' },
  'retaining_wall_block':              { rate: 185,  unit: 'm²',  labour: 0.55, materials: 0.45, description: 'Retaining wall concrete block 200mm reinforced' },
  'garden_wall_brick':                 { rate: 145,  unit: 'm²',  labour: 0.55, materials: 0.45, description: 'Garden wall one brick thick in facing bricks' },
  'gate_timber':                       { rate: 450,  unit: 'Nr',  labour: 0.50, materials: 0.50, description: 'Timber gate hardwood with ironmongery and posts' },
  'gate_metal':                        { rate: 650,  unit: 'Nr',  labour: 0.45, materials: 0.55, description: 'Metal gate galvanised and painted with posts' },
  'landscaping_allowance':             { rate: 2500, unit: 'Item',labour: 0.60, materials: 0.40, description: 'Landscaping allowance turf planting beds and borders' },
  'drainage_new_run':                  { rate: 125,  unit: 'm',   labour: 0.65, materials: 0.35, description: 'New drainage run 110mm UPVC to fall incl. bed and surround' },
  'manhole_inspection_chamber':        { rate: 650,  unit: 'Nr',  labour: 0.55, materials: 0.45, description: 'Inspection chamber 450mm dia polypropylene to invert' },
  // Asbestos
  'asbestos_survey':                   { rate: 450,  unit: 'Item',labour: 1.00, materials: 0.00, description: 'Asbestos management survey (R&D survey)' },
  'asbestos_removal':                  { rate: 1500, unit: 'Item',labour: 0.80, materials: 0.20, description: 'Licensed asbestos removal and disposal (allowance per location)' },
  // Insulation (refurbishment)
  'loft_insulation_topup':             { rate: 12,   unit: 'm²',  labour: 0.40, materials: 0.60, description: 'Top up loft insulation to 300mm mineral wool' },
  'internal_wall_insulation':          { rate: 55,   unit: 'm²',  labour: 0.50, materials: 0.50, description: 'Internal wall insulation 50mm PIR with plasterboard laminate' },
  'external_wall_insulation':          { rate: 95,   unit: 'm²',  labour: 0.50, materials: 0.50, description: 'External wall insulation EWI system 90mm with render finish' },
  'floor_insulation_suspended':        { rate: 32,   unit: 'm²',  labour: 0.50, materials: 0.50, description: 'Insulation to suspended timber floor mineral wool between joists' },
  // Provisional sums & professional fees
  'provisional_sum':                   { rate: 1,    unit: 'Item',labour: 0.00, materials: 1.00, description: 'Provisional sum' },
  'architect_fees':                    { rate: 5500, unit: 'Item',labour: 0.00, materials: 1.00, description: 'Architect fees design and contract administration' },
  'planning_application':              { rate: 462,  unit: 'Item',labour: 0.00, materials: 1.00, description: 'Planning application fee (householder)' },
  'cdm_principal_designer':            { rate: 1800, unit: 'Item',labour: 0.00, materials: 1.00, description: 'CDM Principal Designer fee' },
  'project_management':                { rate: 3500, unit: 'Item',labour: 0.00, materials: 1.00, description: 'Project management fee' },

  // Prelims
  'scaffolding':                       { rate: 22,   unit: 'm²', labour: 0.60, materials: 0.40, description: 'Independent scaffold two-storey incl. erect, adapt, dismantle' },
  'scaffolding_two_storey':            { rate: 22,   unit: 'm²', labour: 0.60, materials: 0.40, description: 'Independent scaffold two-storey incl. erect, adapt, dismantle' },
  'site_setup_scaffold':               { rate: 2200, unit: 'Item',labour: 0.70, materials: 0.30, description: 'Site setup hoarding scaffold incl. scaffold licence if required' },
  'skip_hire_8yd':                     { rate: 320,  unit: 'Nr',  labour: 0.10, materials: 0.90, description: 'Skip hire 8-yard' },
  'site_welfare':                      { rate: 650,  unit: 'Item',labour: 0.50, materials: 0.50, description: 'Site welfare PPE temporary power & water connection' },
  'building_control_fees':             { rate: 950,  unit: 'Item',labour: 0.00, materials: 1.00, description: 'Building Control application & inspection fees' },
  'party_wall_surveyor':               { rate: 1200, unit: 'Item',labour: 0.00, materials: 1.00, description: 'Party Wall surveyor fee (if applicable under PWA 1996)' },
  'structural_engineer_fees':          { rate: 2200, unit: 'Item',labour: 0.00, materials: 1.00, description: 'Structural engineer fees design & site inspections' },
  'snagging_clearance':                { rate: 650,  unit: 'Item',labour: 0.80, materials: 0.20, description: 'Clearance & clean at completion snagging allowance' },
  // ============================================
  // ADDITIONAL COMMON RATES — covers items frequently
  // falling through to AI estimation on new accounts
  // ============================================
  // Insulated plasterboard / dry-lining
  'celotex_tb4020_insulated_plasterboard': { rate: 28, unit: 'm²', labour: 0.55, materials: 0.45, description: 'Celotex TB4020 insulated plasterboard 40mm face-fixed to studs' },
  'custom_celotex_tb4020':             { rate: 28,   unit: 'm²', labour: 0.55, materials: 0.45, description: 'Celotex TB4020 insulated plasterboard 40mm face-fixed with battens and service void' },
  'insulated_plasterboard':            { rate: 28,   unit: 'm²', labour: 0.55, materials: 0.45, description: 'Insulated plasterboard laminate 40-50mm fixed to masonry or studs' },
  // Cladding systems
  'composite_cladding':                { rate: 75,   unit: 'm²', labour: 0.50, materials: 0.50, description: 'Composite cladding on counter-battens with breathable membrane and cavity barriers' },
  'custom_composite_cladding':         { rate: 75,   unit: 'm²', labour: 0.50, materials: 0.50, description: 'Composite cladding on battens with breathable membrane, cavity barriers at 8m centres' },
  'stone_cladding':                    { rate: 95,   unit: 'm²', labour: 0.45, materials: 0.55, description: 'Stone cladding to lower walls incl. fixings and ventilation gap' },
  'custom_stone_cladding_base':        { rate: 95,   unit: 'm²', labour: 0.45, materials: 0.55, description: 'Stone cladding to base/lower walls per client specification' },
  'zinc_cladding':                     { rate: 125,  unit: 'm²', labour: 0.50, materials: 0.50, description: 'Standing seam zinc cladding on plywood substrate' },
  'fibre_cement_cladding':             { rate: 65,   unit: 'm²', labour: 0.50, materials: 0.50, description: 'Fibre cement cladding (Cedral/Marley) on battens with membrane' },
  'render_on_insulation':              { rate: 85,   unit: 'm²', labour: 0.50, materials: 0.50, description: 'Silicone render on EWI system with insulation and mesh' },
  // Timber frame construction
  'timber_frame_wall_panel':           { rate: 85,   unit: 'm²', labour: 0.45, materials: 0.55, description: 'Timber frame wall panel factory-made incl. studs, sheathing, breather membrane' },
  'custom_timber_frame_panels':        { rate: 85,   unit: 'm²', labour: 0.45, materials: 0.55, description: 'Timber frame wall panels erected on sole plate' },
  'breathable_membrane_walls':         { rate: 8,    unit: 'm²', labour: 0.30, materials: 0.70, description: 'Breathable membrane to external walls (Tyvek/Protect)' },
  // OSB / structural boarding
  'osb_sheathing':                     { rate: 18,   unit: 'm²', labour: 0.40, materials: 0.60, description: '11mm OSB3 sheathing to timber frame walls' },
  'custom_osb_sarking':                { rate: 22,   unit: 'm²', labour: 0.40, materials: 0.60, description: '18mm OSB3 sarking board to roof structure' },
  // Floor finishes (commonly missing)
  'plywood_flooring':                  { rate: 32,   unit: 'm²', labour: 0.45, materials: 0.55, description: '18mm structural plywood flooring to joists or battens' },
  'laminate_flooring':                 { rate: 25,   unit: 'm²', labour: 0.35, materials: 0.65, description: 'Laminate flooring supply and lay incl. underlay and trims' },
  'vinyl_flooring':                    { rate: 32,   unit: 'm²', labour: 0.40, materials: 0.60, description: 'Vinyl flooring sheet or tile supply and lay incl. adhesive' },
  'ceramic_floor_tiles':               { rate: 65,   unit: 'm²', labour: 0.50, materials: 0.50, description: 'Ceramic floor tiles supply and fix incl. adhesive and grout' },
  'ceramic_floor_tiles_ensuite':       { rate: 72,   unit: 'm²', labour: 0.50, materials: 0.50, description: 'Ceramic/porcelain floor tiles to en-suite/bathroom incl. adhesive and grout' },
  'porcelain_floor_tiles':             { rate: 75,   unit: 'm²', labour: 0.50, materials: 0.50, description: 'Porcelain floor tiles supply and fix incl. adhesive and grout' },
  'engineered_timber_flooring':        { rate: 55,   unit: 'm²', labour: 0.40, materials: 0.60, description: 'Engineered timber flooring supply and lay incl. underlay and trims' },
  // Doors
  'internal_door_standard':            { rate: 380,  unit: 'Nr', labour: 0.55, materials: 0.45, description: 'Internal door standard timber incl. lining, architrave, ironmongery' },
  'garage_door_up_over':               { rate: 750,  unit: 'Nr', labour: 0.35, materials: 0.65, description: 'Up-and-over garage door steel/GRP incl. frame and ironmongery' },
  'garage_door_sectional':             { rate: 1200, unit: 'Nr', labour: 0.35, materials: 0.65, description: 'Sectional insulated garage door with electric opener' },
  'sliding_patio_door':                { rate: 2200, unit: 'Nr', labour: 0.30, materials: 0.70, description: 'Aluminium sliding patio door double glazed thermally broken' },
  'french_doors':                      { rate: 1800, unit: 'Nr', labour: 0.30, materials: 0.70, description: 'French doors aluminium or timber double glazed pair' },
  // Heating
  'combi_boiler_mid':                  { rate: 3200, unit: 'Nr', labour: 0.45, materials: 0.55, description: 'Combi boiler mid range (Vaillant/Worcester) supply and install incl. flue' },
  'combi_boiler_high':                 { rate: 4200, unit: 'Nr', labour: 0.45, materials: 0.55, description: 'Combi boiler high spec supply and install incl. flue and controls' },
  'boiler_relocation':                 { rate: 1800, unit: 'Item', labour: 0.65, materials: 0.35, description: 'Relocate existing boiler to new position incl. new flue and pipework' },
  'radiator_standard':                 { rate: 280,  unit: 'Nr', labour: 0.45, materials: 0.55, description: 'Radiator standard panel type supply fix and connect' },
  'underfloor_heating':                { rate: 45,   unit: 'm²', labour: 0.50, materials: 0.50, description: 'Underfloor heating wet system pipe and manifold' },
  // Kitchen
  'kitchen_worktop_laminate':          { rate: 120,  unit: 'm',  labour: 0.40, materials: 0.60, description: 'Kitchen worktop laminate supply and fit incl. end caps' },
  'kitchen_worktop_stone':             { rate: 350,  unit: 'm',  labour: 0.35, materials: 0.65, description: 'Kitchen worktop stone/quartz supply and fit templated' },
  'custom_kitchen_fitout':             { rate: 8500, unit: 'Nr', labour: 0.40, materials: 0.60, description: 'Kitchen fit-out mid range units, worktop, sink, taps' },
  // Electrical (per-m² rates for rewire/whole-house)
  'full_electrical_installation':      { rate: 65,   unit: 'm²', labour: 0.75, materials: 0.25, description: 'Full electrical installation per m² incl. sockets, lights, consumer unit' },
  'custom_electrical_installation':    { rate: 65,   unit: 'm²', labour: 0.75, materials: 0.25, description: 'Full electrical first and second fix per m² floor area' },
  // Sundries / management
  'custom_skirting_boxing':            { rate: 22,   unit: 'm',  labour: 0.60, materials: 0.40, description: 'Service boxing MDF or softwood to conceal pipework' },
  'service_boxing':                    { rate: 22,   unit: 'm',  labour: 0.60, materials: 0.40, description: 'Service boxing MDF or softwood to conceal pipework' },
  'custom_sundries_management':        { rate: 1500, unit: 'Item', labour: 0.70, materials: 0.30, description: 'Sundries and site management allowance' },
  'site_management':                   { rate: 1500, unit: 'Item', labour: 0.70, materials: 0.30, description: 'Site management and supervision allowance' },
  // Roof — additional variants
  'roof_trusses_fink':                 { rate: 35,   unit: 'm²', labour: 0.40, materials: 0.60, description: 'Fink truss roof system factory made delivered and craned' },
  'natural_slate_roofing_scottish':    { rate: 105,  unit: 'm²', labour: 0.50, materials: 0.50, description: 'Natural slate roofing Scottish/reclaimed on battens incl. fittings' },
  'lead_valley_gutter':                { rate: 165,  unit: 'm',  labour: 0.55, materials: 0.45, description: 'Lead Code 5 valley gutter on boarding' },
  'ridge_tiles_dry_fix':               { rate: 45,   unit: 'm',  labour: 0.50, materials: 0.50, description: 'Ridge tiles dry-fix system on GRP roll' },
  'hip_tiles':                         { rate: 48,   unit: 'm',  labour: 0.50, materials: 0.50, description: 'Hip tiles on mortar bed or dry-fix' },
  // Velux variants
  'velux_sk06':                        { rate: 1650, unit: 'Nr', labour: 0.45, materials: 0.55, description: 'Velux INTEGRA SK06 roof window 1140x1180mm solar powered incl. flashings' },
  'velux_sk06_integra':                { rate: 1650, unit: 'Nr', labour: 0.45, materials: 0.55, description: 'Velux INTEGRA SK06 solar-powered roof window incl. flashings' },
  'custom_velux_sk06':                 { rate: 1650, unit: 'Nr', labour: 0.45, materials: 0.55, description: 'Velux INTEGRA SK06 solar-powered roof window incl. flashings' },
  // Chimney demolition
  'chimney_demolition':                { rate: 1800, unit: 'Nr', labour: 0.80, materials: 0.20, description: 'Demolish chimney stack down to roof level and make good' },
  'chimney_demolition_full':           { rate: 2500, unit: 'Nr', labour: 0.80, materials: 0.20, description: 'Demolish chimney stack full height and make good' },
  // Store/outbuilding demolition
  'outbuilding_demolition':            { rate: 1200, unit: 'Nr', labour: 0.85, materials: 0.15, description: 'Demolish small outbuilding/store and cart away' },
  'store_demolition':                  { rate: 1200, unit: 'Nr', labour: 0.85, materials: 0.15, description: 'Demolish store/shed structure and dispose' },
  // Drainage — additional
  'gully_trapped':                     { rate: 185,  unit: 'Nr', labour: 0.55, materials: 0.45, description: 'Trapped gully 110mm with grid and connection' },
  'soakaway':                          { rate: 650,  unit: 'Nr', labour: 0.60, materials: 0.40, description: 'Soakaway crate system incl. geotextile and connection' },
  'downpipe_68mm':                     { rate: 28,   unit: 'm',  labour: 0.50, materials: 0.50, description: '68mm UPVC rainwater downpipe with brackets and shoe' },
  'rwp_connection':                    { rate: 250,  unit: 'Nr', labour: 0.60, materials: 0.40, description: 'Rainwater downpipe connection to below-ground drainage' },
  // Bifold — extra large
  'bifold_door_aluminium_xlarge':      { rate: 5800, unit: 'Nr', labour: 0.30, materials: 0.70, description: 'Aluminium bi-fold door extra large (5m+ wide, 6+ panels) thermally broken' },
  // Structural
  'padstone':                          { rate: 65,   unit: 'Nr', labour: 0.50, materials: 0.50, description: 'Precast concrete padstone 440x215x100mm bedded in mortar' },
  'wall_plate_timber':                 { rate: 14,   unit: 'm',  labour: 0.55, materials: 0.45, description: 'Timber wall plate 100x75mm treated softwood bolted to blockwork' },
  'joist_hanger':                      { rate: 8,    unit: 'Nr', labour: 0.60, materials: 0.40, description: 'Joist hanger galvanised steel for timber joist' },
  'floor_joists_c24':                  { rate: 18,   unit: 'm',  labour: 0.55, materials: 0.45, description: 'C24 treated softwood floor joists 225x50mm at 400mm centres' },
  'concrete_lintel':                   { rate: 55,   unit: 'Nr', labour: 0.45, materials: 0.55, description: 'Precast concrete lintel to openings' },
  'fascia_board_timber':               { rate: 45,   unit: 'm',  labour: 0.50, materials: 0.50, description: 'Timber fascia board 150mm with soffit and guttering' },
  // Misc commonly extracted items
  'threshold_strip':                   { rate: 25,   unit: 'Nr', labour: 0.50, materials: 0.50, description: 'Threshold strip aluminium at door openings' },
  'architrave':                        { rate: 14,   unit: 'm',  labour: 0.65, materials: 0.35, description: 'Architrave MDF or softwood ogee profile' },
  'lintels_precast':                   { rate: 55,   unit: 'Nr', labour: 0.45, materials: 0.55, description: 'Precast concrete lintel to openings' },
  'cavity_tray':                       { rate: 18,   unit: 'm',  labour: 0.40, materials: 0.60, description: 'Cavity tray DPC at lintels and abutments' },
  'ventilation_grille':                { rate: 35,   unit: 'Nr', labour: 0.50, materials: 0.50, description: 'Air brick / ventilation grille 215x140mm' },
  'door_frames_hardwood':              { rate: 185,  unit: 'Nr', labour: 0.55, materials: 0.45, description: 'Hardwood door frame/lining set with stops and fixings' },
  'window_cills_stone':                { rate: 85,   unit: 'Nr', labour: 0.45, materials: 0.55, description: 'Reconstituted stone window cill 150mm wide including bedding' },
  'make_good_existing':                { rate: 450,  unit: 'Item',labour: 0.75, materials: 0.25, description: 'Make good to existing structure at junction with new works' },
  'opening_formation':                 { rate: 650,  unit: 'Nr', labour: 0.70, materials: 0.30, description: 'Form new opening in existing wall including temporary support and making good' },
  'stair_opening_formation':           { rate: 850,  unit: 'Nr', labour: 0.70, materials: 0.30, description: 'Form opening in existing floor for staircase including trimming joists' },
  // ============================================
  // INFRASTRUCTURE / UTILITIES / ESB RATES
  // ============================================
  'traffic_management_plan':           { rate: 1300, unit: 'Item',labour: 0.60, materials: 0.40, description: 'Traffic Management Plan — design, installation, hire and dismantle; including all signage, cones, barriers and liaison with Local Authority/County Council; for full duration of contract' },
  'site_fencing_hoarding':             { rate: 850,  unit: 'Item',labour: 0.60, materials: 0.40, description: 'Supply, erect and dismantle all required fencing, hoarding, road plates, pedestrian barriers and safety equipment to allow completion of works safely; including temporary lighting as required' },
  'site_establishment_utility':        { rate: 1200, unit: 'Item',labour: 0.70, materials: 0.30, description: 'Contractor\'s general site establishment; attendance on ESB Networks, school management and local authorities throughout the contract period' },
  'trench_excavation_duct':            { rate: 49.5, unit: 'm',   labour: 0.75, materials: 0.25, description: 'Excavate trench for 125mm ESB duct; average depth 1.00–1.50m; in grass/soft ground; including grading trench bottom and trimming sides; backfill with selected granular material to clause 804, compacted in 300mm layers; including non-degradable marker tape with tracer wire installed 350mm below finished surface; dispose of surplus excavated' },
  'trench_excavation_road':            { rate: 132,  unit: 'm',   labour: 0.70, materials: 0.30, description: 'Excavate trench for 125mm ESB duct; average depth 1.00–1.50m; in existing macadam road surface (approx. 180mm macadam on compacted hardcore); breaking up and lifting road surface prior to excavation; backfill with compacted granular material clause 804; reinstate road surface to match existing with 180mm bitmac and' },
  'concrete_footpath_reinstatement':   { rate: 93.5, unit: 'm',   labour: 0.65, materials: 0.35, description: 'Extra over excavation: breaking up existing 100mm concrete footpath on consolidated hardcore; cutting, lifting and disposing; reinstating with new 100mm concrete path to match existing; including formwork and curing' },
  'surface_water_disposal_excav':      { rate: 880,  unit: 'Item',labour: 0.50, materials: 0.50, description: 'Surface water disposal — pumping, bailing or other means of removing water from excavations as and when required throughout the contract period; allow provisional sum' },
  'granular_backfill_clause804':       { rate: 38.5, unit: 'm³',  labour: 0.40, materials: 0.60, description: 'Granular backfill material to clause 804 compacted in layers above sand bed' },
  'disposal_excavated_material':       { rate: 27.5, unit: 'm³',  labour: 0.60, materials: 0.40, description: 'Disposal of excavated material off site to licensed tip; including loading, transport and tipping charges; 100% bulking allowance' },
  'sand_bed_surround_duct':            { rate: 27.5, unit: 'm',   labour: 0.45, materials: 0.55, description: 'Sand bed and surround to 125mm duct; minimum 150mm bed below duct, 150mm above; compacted; for full external trench length' },
  'cable_duct_125mm':                  { rate: 38.5, unit: 'm',   labour: 0.50, materials: 0.50, description: 'ESB Networks-approved 125mm nominal diameter red-banded HDPE cable duct; laid and jointed in trench in accordance with ESB Networks specification; including all couplings, end caps and draw wire; bedded and surrounded in sand as described' },
  'duct_hole_cavity_wall':             { rate: 198,  unit: 'Nr',  labour: 0.50, materials: 0.50, description: 'Extra over 125mm cable duct: forming/cutting hole through existing blockwork cavity wall; 465mm overall thickness; nominal duct size 125mm; including making good both faces; sealing with fire-rated mortar on internal face' },
  'duct_hole_external_wall':           { rate: 132,  unit: 'Nr',  labour: 0.50, materials: 0.50, description: 'Extra over 125mm cable duct: forming/cutting hole through existing blockwork external wall; 250mm thickness; nominal duct size 125mm; including making good both faces' },
  'marker_tape_tracer_wire':           { rate: 8.8,  unit: 'm',   labour: 0.30, materials: 0.70, description: 'Non-degradable marker tape with tracer wire installed 350mm below finished surface; for full trench length' },
  'esb_mini_pillar_vault':             { rate: 4950, unit: 'Nr',  labour: 0.50, materials: 0.50, description: 'Supply and install new ESB Networks-approved Mini Pillar at site boundary; including concrete surround/base, all connections, earthing and testing; handover and commissioning with ESB Networks; no overhead poles required' },
  'esb_metering_pillar':               { rate: 2350, unit: 'Nr',  labour: 0.40, materials: 0.60, description: 'Supply and install new ESB Networks-approved Metering Pillar on school grounds at location indicated on drawing; including all connections, earthing, sealing and testing; commissioning with ESB Networks meter installer' },
  'esb_connection_provisional':        { rate: 2500, unit: 'Item',labour: 0.00, materials: 1.00, description: 'Provisional sum: ESB Networks connection charge, meter installation and commissioning fee payable directly to ESB (pass-through; to be confirmed with ESB Networks)' },
  'internal_duct_run':                 { rate: 38,   unit: 'm',   labour: 0.58, materials: 0.42, description: 'Supply and install 125mm nominal diameter ESB-approved conduit/duct through existing attic areas; run from point of entry at foundation/wall level up and through attic to main ESB distribution board; including all supports, fixings, bends, couplings, draw wire and allow for all necessary builders\' work in connection with internal duct runs' },
  'builders_work_internal_duct':       { rate: 750,  unit: 'Item',labour: 0.80, materials: 0.20, description: 'Allow for all necessary builders\' work in connection with internal duct runs; including cutting/forming penetrations through internal partitions, ceilings or structural elements as required; making good all disturbed surfaces; provisional sum' },
};


// ═══════════════════════════════════════════════════════════════════════
// COMMERCIAL / NON-DOMESTIC RATES
//
// The library above is a domestic library. Everything in it — a bathroom, an
// en-suite, a bi-fold door, a Velux — describes a house. When a 470 m2 sports
// pavilion came through with commercial ventilation, a cafe kitchen, changing
// rooms and accessible WCs, not one line matched a key, so all 114 rates were
// invented by estimateFallbackRate()'s keyword ladder and by the model, and
// then rescaled to a domestic cost-per-m2 envelope. The bill reconciled and was
// fiction.
//
// These are UK all-in rates (labour + materials + plant, delivered and fixed)
// for mid-range non-domestic work at a national baseline, before the location
// factor. They exclude preliminaries percentages, overheads & profit and VAT,
// which the summary adds. They are a LIBRARY BASELINE, not a quotation: for
// specialist packages (curtain walling, VRF, sprinklers) a subcontract quote
// beats this rate every time, and the coverage gate says so on the bill.
// ═══════════════════════════════════════════════════════════════════════
const COMMERCIAL_RATES = {
  // ── Preliminaries and site establishment ──
  'comm_site_setup':                   { rate: 8500,  unit: 'Item', labour: 0.45, materials: 0.55, description: 'Commercial site establishment: hoarding, gates, signage, temporary services connections, setting out' },
  'comm_site_management_week':         { rate: 1850,  unit: 'wk',   labour: 1.00, materials: 0.00, description: 'Site management and supervision: site agent plus working foreman, per week of contract programme' },
  'comm_welfare_cabins_week':          { rate: 340,   unit: 'wk',   labour: 0.10, materials: 0.90, description: 'Welfare: canteen, drying room, WC and site office cabins including servicing, per week' },
  'comm_cdm_hs_management':            { rate: 6500,  unit: 'Item', labour: 0.90, materials: 0.10, description: 'CDM principal contractor duties: H&S management, RAMS, temporary works coordination, F10' },
  'comm_insurances_contract_works':    { rate: 4200,  unit: 'Item', labour: 0.00, materials: 1.00, description: 'Contract works and public liability insurances for the duration of the contract' },
  'comm_temporary_protection':         { rate: 3800,  unit: 'Item', labour: 0.70, materials: 0.30, description: 'Temporary protection and segregation to retained premises in occupation during the works' },
  'comm_scaffold_commercial':          { rate: 28,    unit: 'm2',   labour: 0.60, materials: 0.40, description: 'Independent tied scaffold to commercial facade, measured on elevation area; erect, hire 12 weeks, dismantle' },
  'comm_om_manuals_as_built':          { rate: 3200,  unit: 'Item', labour: 0.95, materials: 0.05, description: 'As-installed record drawings, O&M manuals and Building Regulations handover documentation' },
  'comm_builders_clean':               { rate: 6.5,   unit: 'm2',   labour: 0.85, materials: 0.15, description: 'Builders clean and sparkle clean on completion, measured over gross internal floor area' },

  // ── Demolition and enabling ──
  'comm_demolition_structure':         { rate: 85,    unit: 'm2',   labour: 0.55, materials: 0.45, description: 'Demolition of single-storey commercial structure to slab level including arisings off site, measured on footprint' },
  'comm_soft_strip_commercial':        { rate: 42,    unit: 'm2',   labour: 0.75, materials: 0.25, description: 'Soft strip of non-domestic interior: finishes, fittings, services and partitions, measured on floor area' },
  'comm_asbestos_removal_licensed':    { rate: 95,    unit: 'm2',   labour: 0.70, materials: 0.30, description: 'Licensed asbestos removal under full enclosure including air testing and consignment, measured on treated area' },

  // ── Substructure ──
  'comm_pad_foundation_rc':            { rate: 420,   unit: 'm3',   labour: 0.40, materials: 0.60, description: 'Reinforced concrete pad foundation to engineer design including excavation, formwork, reinforcement and disposal' },
  'comm_ground_beam_rc':               { rate: 385,   unit: 'm',    labour: 0.42, materials: 0.58, description: 'Reinforced concrete ground beam including excavation, formwork, reinforcement, concrete and backfill' },
  'comm_piling_cfa_300':               { rate: 78,    unit: 'm',    labour: 0.30, materials: 0.70, description: 'CFA piling 300mm diameter including mobilisation apportioned, reinforcement cage, and pile trimming' },
  'comm_slab_power_floated_200mm':     { rate: 145,   unit: 'm2',   labour: 0.35, materials: 0.65, description: '200mm reinforced power-floated ground-bearing slab on hardcore and DPM including mesh and joints' },

  // ── Frame and structure ──
  'comm_structural_steel_erected':     { rate: 3450,  unit: 't',    labour: 0.30, materials: 0.70, description: 'Structural steelwork to engineer design: fabricate, shop-prime, deliver and erect including connections and holding-down bolts' },
  'comm_steel_fire_protection_60min':  { rate: 34,    unit: 'm2',   labour: 0.55, materials: 0.45, description: 'Intumescent fire protection to structural steel, 60 minute rating, measured on steel surface area' },
  'comm_metal_deck_composite_slab':    { rate: 165,   unit: 'm2',   labour: 0.35, materials: 0.65, description: 'Composite metal deck floor with mesh reinforcement, concrete topping, edge trim and through-deck studs' },
  'comm_precast_concrete_stair':       { rate: 4800,  unit: 'Nr',   labour: 0.25, materials: 0.75, description: 'Precast concrete stair flight and half landing delivered and craned into position, including bearings' },

  // ── Envelope ──
  'comm_curtain_walling':              { rate: 780,   unit: 'm2',   labour: 0.35, materials: 0.65, description: 'Polyester powder-coated aluminium curtain walling, thermally broken, double-glazed, including opening vents and cills' },
  'comm_structural_glazing':           { rate: 1250,  unit: 'm2',   labour: 0.30, materials: 0.70, description: 'Structural silicone glazed facade with minimal sightlines, thermally broken, including specialist design and installation' },
  'comm_shopfront_glazing':            { rate: 620,   unit: 'm2',   labour: 0.35, materials: 0.65, description: 'Commercial shopfront glazing in aluminium framing including entrance doors and closers' },
  'comm_aluminium_window_commercial':  { rate: 720,   unit: 'm2',   labour: 0.35, materials: 0.65, description: 'Commercial-grade polyester powder-coated aluminium windows and doors, double glazed, including ironmongery and trickle vents' },
  'comm_composite_cladding_panel':     { rate: 185,   unit: 'm2',   labour: 0.40, materials: 0.60, description: 'Insulated composite cladding panel system on rails including flashings, trims and fixings' },
  'comm_rainscreen_cladding':          { rate: 265,   unit: 'm2',   labour: 0.45, materials: 0.55, description: 'Ventilated rainscreen cladding on helping-hand carrier system including insulation, breather membrane and cavity barriers' },
  'comm_brickwork_facing_commercial':  { rate: 175,   unit: 'm2',   labour: 0.55, materials: 0.45, description: 'Facing brickwork outer skin to commercial building including stainless ties, movement joints, cavity trays and scaffolding attendance' },
  'comm_blockwork_dense_140':          { rate: 105,   unit: 'm2',   labour: 0.55, materials: 0.45, description: '140mm dense concrete blockwork inner leaf or partition laid in gauged mortar including bed joint reinforcement' },
  'comm_single_ply_roof_commercial':   { rate: 135,   unit: 'm2',   labour: 0.35, materials: 0.65, description: 'Mechanically fixed single-ply membrane warm roof on insulation and vapour control layer including upstands and outlets' },
  'comm_roof_insulation_commercial':   { rate: 48,    unit: 'm2',   labour: 0.30, materials: 0.70, description: 'Tapered PIR roof insulation to falls including vapour control layer, laid to commercial roof deck' },
  'comm_rooflight_polycarbonate':      { rate: 385,   unit: 'm2',   labour: 0.35, materials: 0.65, description: 'Multiwall polycarbonate or GRP rooflight including kerbs, flashings and non-fragile classification' },
  'comm_industrial_door_sectional':    { rate: 4200,  unit: 'Nr',   labour: 0.25, materials: 0.75, description: 'Insulated sectional overhead door, electrically operated, including tracks, motor, safety edge and commissioning' },
  'comm_doorset_commercial_fd30':      { rate: 1250,  unit: 'Nr',   labour: 0.30, materials: 0.70, description: 'FD30S certified commercial doorset with frame, intumescent seals, vision panel and hardwood lippings' },
  'comm_doorset_commercial_fd60':      { rate: 1650,  unit: 'Nr',   labour: 0.30, materials: 0.70, description: 'FD60S certified commercial doorset with frame, intumescent seals, vision panel and hardwood lippings' },
  'comm_ironmongery_commercial_set':   { rate: 380,   unit: 'Nr',   labour: 0.30, materials: 0.70, description: 'Commercial ironmongery set per leaf to schedule: hinges, closer, lever furniture, lock and signage' },

  // ── Internal fabric and finishes ──
  'comm_metsec_partition_boarded':     { rate: 105,   unit: 'm2',   labour: 0.55, materials: 0.45, description: 'Metal stud partition boarded both sides, taped and jointed, including insulation and head deflection detail' },
  'comm_partition_fire_60min':         { rate: 135,   unit: 'm2',   labour: 0.55, materials: 0.45, description: '60 minute fire-rated partition, twin-layer boarded both sides, including fire stopping at head and abutments' },
  'comm_suspended_ceiling_grid_tile':  { rate: 46,    unit: 'm2',   labour: 0.50, materials: 0.50, description: 'Exposed grid suspended ceiling with mineral fibre tiles including hangers, perimeter trim and tile cutting to services' },
  'comm_mf_ceiling_plasterboard':      { rate: 62,    unit: 'm2',   labour: 0.55, materials: 0.45, description: 'MF suspended plasterboard ceiling, taped, jointed and skimmed, including access hatches' },
  'comm_raised_access_floor':          { rate: 78,    unit: 'm2',   labour: 0.35, materials: 0.65, description: 'Medium-grade raised access floor on adjustable pedestals including cutting to perimeter and service outlets' },
  'comm_hygienic_wall_panel':          { rate: 88,    unit: 'm2',   labour: 0.45, materials: 0.55, description: 'Hygienic PVC wall panelling to wet and food-preparation areas including trims, capping and sealed joints' },
  'comm_ips_panel_system':             { rate: 620,   unit: 'm',    labour: 0.40, materials: 0.60, description: 'IPS duct panel system to sanitary installations including access panels, framing and fixings, measured per metre of run' },
  'comm_toilet_cubicle_hpl':           { rate: 780,   unit: 'Nr',   labour: 0.30, materials: 0.70, description: 'HPL toilet or changing cubicle including pilasters, door, ironmongery and headrail' },
  'comm_shower_cubicle_commercial':    { rate: 950,   unit: 'Nr',   labour: 0.30, materials: 0.70, description: 'Commercial shower cubicle with HPL panels, curtain rail or door, and slip-resistant base' },
  'comm_vinyl_safety_flooring':        { rate: 52,    unit: 'm2',   labour: 0.50, materials: 0.50, description: 'Slip-resistant safety vinyl flooring, welded seams, coved skirting, on latex smoothing compound' },
  'comm_carpet_tile_commercial':       { rate: 38,    unit: 'm2',   labour: 0.35, materials: 0.65, description: 'Heavy-contract carpet tiles on tackifier including door bars and perimeter trim' },
  'comm_resin_floor_screed':           { rate: 72,    unit: 'm2',   labour: 0.45, materials: 0.55, description: 'Resin floor screed to kitchen or plant areas including primer, coving and anti-slip aggregate' },
  'comm_decoration_commercial':        { rate: 12,    unit: 'm2',   labour: 0.75, materials: 0.25, description: 'Contract emulsion decoration, mist coat and two finish coats to plastered or boarded surfaces' },
  'comm_locker_bank':                  { rate: 165,   unit: 'Nr',   labour: 0.15, materials: 0.85, description: 'Laminate changing-room locker per compartment including plinth, bench fixing and locks' },
  'comm_bench_changing_room':          { rate: 210,   unit: 'm',    labour: 0.30, materials: 0.70, description: 'Changing room bench with slatted seat, hooks and wall or pedestal support, measured per metre' },
  'comm_balustrade_stainless':         { rate: 480,   unit: 'm',    labour: 0.35, materials: 0.65, description: 'Stainless steel balustrade with infill to Part K including base fixings and handrail' },
  'comm_handrail_commercial':          { rate: 145,   unit: 'm',    labour: 0.40, materials: 0.60, description: 'Wall-mounted commercial handrail including brackets, returns and contrasting finish to Part M' },

  // ── Sanitary ──
  'comm_wc_suite_commercial':          { rate: 620,   unit: 'Nr',   labour: 0.35, materials: 0.65, description: 'Commercial back-to-wall WC suite with concealed cistern, seat and flush plate, connected and tested' },
  'comm_wc_accessible_docm':           { rate: 2400,  unit: 'Nr',   labour: 0.30, materials: 0.70, description: 'Doc M accessible WC pack: WC, basin, grab rails, alarm, mirror and dispensers, installed to Part M' },
  'comm_wash_basin_commercial':        { rate: 480,   unit: 'Nr',   labour: 0.35, materials: 0.65, description: 'Commercial wash basin or vanity bowl with sensor or lever tap, trap and supports, connected and tested' },
  'comm_shower_commercial':            { rate: 890,   unit: 'Nr',   labour: 0.35, materials: 0.65, description: 'Commercial thermostatic shower valve and head with drainage connection, connected, tested and commissioned' },
  'comm_cleaners_sink':                { rate: 520,   unit: 'Nr',   labour: 0.35, materials: 0.65, description: 'Cleaners sink with grating, bucket rest, tiled or panelled splashback and bib taps' },
  'comm_sanitary_accessories_set':     { rate: 340,   unit: 'Nr',   labour: 0.30, materials: 0.70, description: 'Sanitary accessories per position: mirror, soap and towel dispensers, waste bin and coat hook' },

  // ── Mechanical ──
  'comm_ahu_heat_recovery':            { rate: 24000, unit: 'Nr',   labour: 0.25, materials: 0.75, description: 'Packaged heat-recovery air handling unit supplied, positioned, connected, commissioned and balanced' },
  'comm_ventilation_ductwork':         { rate: 145,   unit: 'm',    labour: 0.45, materials: 0.55, description: 'Galvanised ventilation ductwork including supports, fire dampers, grilles, insulation and commissioning' },
  'comm_vrf_outdoor_unit':             { rate: 9500,  unit: 'Nr',   labour: 0.25, materials: 0.75, description: 'VRF or VRV outdoor condensing unit including anti-vibration mounts, refrigerant charge and commissioning' },
  'comm_vrf_indoor_unit':              { rate: 2400,  unit: 'Nr',   labour: 0.30, materials: 0.70, description: 'VRF indoor fan coil or cassette unit including pipework connection, condensate drain and controls' },
  'comm_ashp_commercial':              { rate: 18500, unit: 'Nr',   labour: 0.25, materials: 0.75, description: 'Commercial air source heat pump including buffer vessel, pipework connections, controls and commissioning' },
  'comm_radiant_panel_heater':         { rate: 780,   unit: 'Nr',   labour: 0.35, materials: 0.65, description: 'Ceiling or wall mounted radiant or fan-infrared panel heater including fixings, wiring and controls' },
  'comm_lthw_pipework':                { rate: 95,    unit: 'm',    labour: 0.50, materials: 0.50, description: 'LTHW heating pipework in steel or press-fit copper including insulation, supports, valves and testing' },
  'comm_hot_cold_water_installation':  { rate: 68,    unit: 'm2',   labour: 0.45, materials: 0.55, description: 'Hot and cold water services distribution including cylinders, boosters, insulation and chlorination, measured over floor area served' },
  'comm_extract_canopy_kitchen':       { rate: 6800,  unit: 'Nr',   labour: 0.25, materials: 0.75, description: 'Stainless steel commercial kitchen extract canopy with filters, fan, ductwork to atmosphere and fire suppression interface' },
  'comm_kitchen_fitout_commercial':    { rate: 2400,  unit: 'm2',   labour: 0.25, materials: 0.75, description: 'Commercial catering kitchen fit-out: stainless units, worktops, sinks and servery, measured over kitchen floor area' },
  'comm_bwic_mande':                   { rate: 18,    unit: 'm2',   labour: 0.80, materials: 0.20, description: 'Builders work in connection with mechanical and electrical services: holes, chases, plinths and fire stopping, over floor area' },

  // ── Electrical and life safety ──
  'comm_electrical_installation':      { rate: 145,   unit: 'm2',   labour: 0.50, materials: 0.50, description: 'Commercial electrical installation: containment, small power, final circuits, earthing and testing, over floor area' },
  'comm_distribution_board_tpn':       { rate: 3200,  unit: 'Nr',   labour: 0.30, materials: 0.70, description: 'Three-phase TP&N distribution board with MCBs and RCBOs, installed, labelled, tested and certified' },
  'comm_led_lighting_commercial':      { rate: 165,   unit: 'Nr',   labour: 0.35, materials: 0.65, description: 'Commercial LED luminaire including driver, suspension or recessing, wiring and controls interface' },
  'comm_emergency_lighting':           { rate: 185,   unit: 'Nr',   labour: 0.35, materials: 0.65, description: 'Maintained or non-maintained emergency luminaire with 3 hour battery, including testing and log book' },
  'comm_fire_alarm_l1':                { rate: 42,    unit: 'm2',   labour: 0.45, materials: 0.55, description: 'Addressable L1 fire alarm and detection system including panel, devices, cause and effect and certification, over floor area' },
  'comm_data_outlet_cat6':             { rate: 165,   unit: 'Nr',   labour: 0.40, materials: 0.60, description: 'Cat 6 structured cabling outlet including containment, patching, labelling and Fluke test result' },
  'comm_pv_array_installed':           { rate: 1150,  unit: 'Nr',   labour: 0.30, materials: 0.70, description: 'Roof-mounted photovoltaic array per kWp installed including mounting system, DC and AC cabling, inverter and G99 commissioning' },
  'comm_sprinkler_installation':       { rate: 42,    unit: 'm2',   labour: 0.40, materials: 0.60, description: 'Sprinkler installation to LPC rules including pipework, heads, valve set and hydraulic calculations, over protected area' },
  'comm_dry_riser':                    { rate: 285,   unit: 'm',    labour: 0.40, materials: 0.60, description: 'Dry riser main including landing valves, inlet breeching, cabinets and pressure testing' },
  'comm_mansafe_fall_restraint':       { rate: 165,   unit: 'm',    labour: 0.40, materials: 0.60, description: 'Roof fall-restraint mansafe line including posts, energy absorbers, anchor testing and certification' },

  // ── External works ──
  'comm_tarmac_road_construction':     { rate: 88,    unit: 'm2',   labour: 0.30, materials: 0.70, description: 'Adoptable-standard tarmac road construction: sub-base, binder and wearing course on prepared formation' },
  'comm_tarmac_footpath':              { rate: 62,    unit: 'm2',   labour: 0.35, materials: 0.65, description: 'Tarmac footpath or apron: sub-base, binder and wearing course including edgings to both sides' },
  'comm_car_park_line_marking':        { rate: 6.5,   unit: 'm2',   labour: 0.60, materials: 0.40, description: 'Thermoplastic car park line marking, bay markings, hatching and accessible bay symbols' },
  'comm_kerb_precast':                 { rate: 58,    unit: 'm',    labour: 0.55, materials: 0.45, description: 'Precast concrete kerb on concrete bed and haunching including radius and dropper units' },
  'comm_fencing_palisade':             { rate: 135,   unit: 'm',    labour: 0.40, materials: 0.60, description: 'Galvanised steel palisade security fencing 2.4m high including posts set in concrete' },
  'comm_fencing_mesh_2400':            { rate: 95,    unit: 'm',    labour: 0.40, materials: 0.60, description: 'Welded mesh security fencing 2.4m high on posts set in concrete including all fittings' },
  'comm_gate_vehicle_commercial':      { rate: 3800,  unit: 'Nr',   labour: 0.30, materials: 0.70, description: 'Vehicle gate to match fencing including posts, hinges, drop bolts and locking' },
  'comm_drainage_commercial_225':      { rate: 195,   unit: 'm',    labour: 0.45, materials: 0.55, description: '225mm below-ground drainage in trench including granular bed and surround, backfill and CCTV survey' },
  'comm_attenuation_crate_system':     { rate: 420,   unit: 'm3',   labour: 0.35, materials: 0.65, description: 'Geocellular stormwater attenuation crate system including geotextile wrap, excavation, backfill and flow control' },
  'comm_external_lighting_column':     { rate: 2200,  unit: 'Nr',   labour: 0.35, materials: 0.65, description: 'External lighting column with LED head including foundation, ducting, cabling and commissioning' },
  'comm_soft_landscaping_commercial':  { rate: 38,    unit: 'm2',   labour: 0.55, materials: 0.45, description: 'Soft landscaping to commercial site: topsoil, cultivation, seeding or turf and 12 month maintenance' },
};

// Merged so every existing BASE_RATES lookup, the crib sheet and the parity
// test see one table. Commercial keys are prefixed `comm_` so a domestic job can
// never collide with one by accident.
Object.assign(BASE_RATES, COMMERCIAL_RATES);

/**
 * Estimate a fallback rate when no base rate or AI estimate exists.
 * Uses the item's unit and description keywords to pick a sensible market rate.
 * This ensures we NEVER price something at £0.
 */
/**
 * A provisional or prime-cost sum is not something to estimate — it is a figure
 * somebody has already stated. Pull it out of the description when it is there.
 *
 * Wolfe Pavilion carried thirteen provisional sums the bill said totalled
 * exactly GBP 75,000; they reached the workbook at GBP 38,375 because nothing
 * read the stated figures. Handles "P.Sum 7 - GBP 5,000", "provisional sum of
 * 12,500", "fixed sum GBP 3.5k".
 */
function statedSumInDescription(description) {
  const d = String(description || '');
  if (!/provisional|p\.?\s?sum|prime cost|\bpc sum\b|fixed sum|allow(?:ance)? of/i.test(d)) return null;
  // Money with a currency symbol, or a bare figure following the sum wording.
  const m = d.match(/[£€]\s*([\d,]+(?:\.\d{1,2})?)\s*(k\b)?/i)
    || d.match(/(?:sum|allowance)\s+(?:of\s+)?([\d,]+(?:\.\d{1,2})?)\s*(k\b)?/i);
  if (!m) return null;
  let v = parseFloat(String(m[1]).replace(/,/g, ''));
  if (!Number.isFinite(v) || v <= 0) return null;
  if (m[2]) v *= 1000;
  // A "sum" under GBP 50 is a reference number, not money ("P.Sum 7").
  return v >= 50 ? v : null;
}

function estimateFallbackRate(item) {
  const desc = (item.description || item.key || '').toLowerCase();
  const unit = (item.unit || '').toLowerCase();

  // A stated sum beats every guess below it, whatever the unit.
  const stated = statedSumInDescription(item.description || item.key);
  if (stated != null && (Number(item.qty) || 1) === 1) return stated;
  // Per-item / lump sum items — estimate by description keywords
  if (unit === 'item' || unit === 'nr' || unit === 'no' || unit === 'nr.' || unit === 'each') {
    if (desc.includes('strip out') && desc.includes('roof'))       return 2200;
    if (desc.includes('demolish') && desc.includes('wall'))        return 2800;
    if (desc.includes('break out') && desc.includes('slab'))       return 85;
    if (desc.includes('cut back') && desc.includes('finish'))      return 1400;
    if (desc.includes('existing wall') && desc.includes('interface')) return 1300;
    if (desc.includes('demolish') || desc.includes('demolition'))  return 3500;
    if (desc.includes('attic truss') || desc.includes('prefab truss')) return 12000;
    if (desc.includes('heat pump') || desc.includes('ashp'))       return 9500;
    if (desc.includes('boiler') && desc.includes('oil'))           return 4500;
    if (desc.includes('boiler') && desc.includes('system'))        return 3800;
    if (desc.includes('boiler'))                                    return 3200;
    if (desc.includes('heating') && desc.includes('extension'))    return 4200;
    if (desc.includes('consumer unit') || desc.includes('fuse board')) return 3200;
    if (desc.includes('lighting') && desc.includes('install'))     return 1800;
    if (desc.includes('power') && desc.includes('socket'))         return 1400;
    if (desc.includes('smoke') || desc.includes('heat detect'))    return 850;
    if (desc.includes('stair') && desc.includes('opening'))        return 750;
    if (desc.includes('staircase') || desc.includes('stair'))      return 4800;
    if (desc.includes('kitchen') && desc.includes('high'))         return 15000;
    if (desc.includes('kitchen'))                                   return 8500;
    if (desc.includes('bathroom') && desc.includes('high'))        return 8500;
    if (desc.includes('bathroom') || desc.includes('en-suite') || desc.includes('ensuite')) return 5500;
    if (desc.includes('shower room') || desc.includes('shower-room')) return 4200;
    if (desc.includes('cloakroom') || desc.includes('wc room'))    return 2800;
    if (desc.includes('velux') && desc.includes('balcon'))          return 4200;
    if (desc.includes('velux') || desc.includes('rooflight') || desc.includes('skylight')) return 1450;
    if (desc.includes('sash') && desc.includes('replac'))          return 1800;
    if (desc.includes('sash') && desc.includes('overhaul'))        return 650;
    if (desc.includes('secondary glaz'))                            return 450;
    if (desc.includes('door') && desc.includes('bi-fold') && (desc.includes('large') || desc.includes('4m') || desc.includes('5m'))) return 4500;
    if (desc.includes('door') && desc.includes('bi-fold') && (desc.includes('small') || desc.includes('2 panel') || desc.includes('1.7') || desc.includes('1.8'))) return 2500;
    if (desc.includes('door') && desc.includes('bi-fold'))         return 3200;
    if (desc.includes('door') && desc.includes('front') && desc.includes('heritage')) return 2200;
    if (desc.includes('door') && desc.includes('external'))        return 1250;
    if (desc.includes('door') && desc.includes('refurb'))          return 350;
    if (desc.includes('door') && desc.includes('glaz'))            return 480;
    if (desc.includes('door'))                                      return 380;
    if (desc.includes('vent panel') || desc.includes('vent light')) return 380;
    if (desc.includes('casement'))                                  return 650;
    if (desc.includes('window') && desc.includes('small'))         return 350;
    if (desc.includes('window') && (desc.includes('large') || desc.includes('1800') || desc.includes('1500'))) return 580;
    if (desc.includes('window'))                                    return 450;
    if (desc.includes('steel') || desc.includes('structural'))     return 3500;
    if (desc.includes('cylinder') || desc.includes('tank'))        return 1200;
    if (desc.includes('chimney') && desc.includes('rebuild'))      return 4500;
    if (desc.includes('chimney'))                                   return 2500;
    if (desc.includes('radiator') && desc.includes('column'))      return 650;
    if (desc.includes('radiator'))                                  return 380;
    if (desc.includes('ensuite') && desc.includes('plumb'))         return 3800;
    if (desc.includes('utility') && desc.includes('plumb'))        return 2500;
    if (desc.includes('foul') && desc.includes('drain'))           return 2800;
    if (desc.includes('rainwater') && desc.includes('drain'))      return 1200;
    if (desc.includes('sanitaryware') || desc.includes('wc') || desc.includes('toilet')) return 650;
    if (desc.includes('shower'))                                    return 580;
    if (desc.includes('strip out') && desc.includes('heat'))       return 750;
    if (desc.includes('strip out') && desc.includes('kitchen'))    return 450;
    if (desc.includes('strip out') && desc.includes('bath'))       return 350;
    if (desc.includes('strip out') && desc.includes('electr'))     return 450;
    if (desc.includes('strip out') || desc.includes('soft strip')) return 350;
    if (desc.includes('asbestos') && desc.includes('remov'))       return 1500;
    if (desc.includes('asbestos') && desc.includes('survey'))      return 450;
    if (desc.includes('fire alarm'))                                return 1200;
    if (desc.includes('intruder') || desc.includes('burglar'))     return 1500;
    if (desc.includes('heating control'))                           return 450;
    if (desc.includes('gas supply') || desc.includes('meter'))     return 850;
    if (desc.includes('manhole') || desc.includes('inspection chamber')) return 650;
    if (desc.includes('gate') && desc.includes('metal'))           return 650;
    if (desc.includes('gate'))                                      return 450;
    if (desc.includes('landscap'))                                  return 2500;
    // Never GBP 1. That was a convention for "the quantity column carries the
    // sum", and the quantity guard that caps a currency-looking Item qty to 1
    // turns a GBP 75,000 provisional sum into GBP 1 with no warning anywhere.
    // With no stated figure this is an unpriced allowance, and the coverage gate
    // reports it as one rather than the bill absorbing a silent zero.
    if (desc.includes('provisional') || desc.includes('p.sum') || desc.includes('prime cost')) return 2500;
    if (desc.includes('sundries') || desc.includes('allowance'))   return 500;
    // Small fittings and accessories — low-value per-Nr items
    if (desc.includes('weep vent') || desc.includes('weep hole'))  return 3;
    if (desc.includes('air admittance') || desc.includes('aav'))   return 35;
    if (desc.includes('cavity barrier') || desc.includes('firestop')) return 18;
    if (desc.includes('wall tie') && desc.includes('replac'))      return 8;
    if (desc.includes('bracket') || desc.includes('fixing'))       return 12;
    if (desc.includes('vent') && !desc.includes('event'))          return 45;
    if (desc.includes('valve'))                                     return 35;
    if (desc.includes('trap'))                                      return 25;
    if (desc.includes('stopcock') || desc.includes('isolat'))      return 25;
    if (desc.includes('backflow'))                                  return 45;
    if (desc.includes('access panel') || desc.includes('inspect')) return 35;
    return 750; // generic lump sum fallback
  }

  // Per m² items
  if (unit === 'm²' || unit === 'm2' || unit === 'sqm') {
    if (desc.includes('strip out') || desc.includes('hack off'))   return 15;
    if (desc.includes('lime render'))                               return 65;
    if (desc.includes('lime plaster'))                              return 48;
    if (desc.includes('lime') && desc.includes('repoint'))         return 85;
    if (desc.includes('render'))                                    return 55;
    if (desc.includes('cladding'))                                  return 145;
    if (desc.includes('external wall insulation') || desc.includes('ewi')) return 95;
    if (desc.includes('internal wall insulation'))                  return 55;
    if (desc.includes('loft insulation') || desc.includes('top up')) return 12;
    if (desc.includes('roof') && desc.includes('insulation'))       return 82;
    if (desc.includes('insulation'))                                return 28;
    if (desc.includes('plasterboard') && desc.includes('fire'))    return 52;
    if (desc.includes('plasterboard') && desc.includes('moisture')) return 42;
    if (desc.includes('plasterboard') || desc.includes('skim'))    return 32;
    if (desc.includes('damp') || desc.includes('tanking'))         return 75;
    if (desc.includes('wall tile') && desc.includes('ensuite'))     return 72;
    if (desc.includes('wall tile') || desc.includes('wall tiling')) return 55;
    if (desc.includes('tile') || desc.includes('tiling'))          return 65;
    if (desc.includes('lvt') || desc.includes('luxury vinyl'))     return 55;
    if (desc.includes('screed'))                                    return 42;
    if (desc.includes('floor') && desc.includes('chip'))           return 28;
    if (desc.includes('floor') && desc.includes('sand'))           return 28;
    if (desc.includes('floor') && desc.includes('board'))          return 35;
    if (desc.includes('carpet'))                                    return 28;
    if (desc.includes('engineered') && desc.includes('timber'))    return 55;
    if (desc.includes('floor'))                                     return 42;
    if (desc.includes('lead') && desc.includes('roof'))            return 175;
    if (desc.includes('natural slate') || desc.includes('welsh slate')) return 95;
    if (desc.includes('clay tile'))                                 return 78;
    if (desc.includes('single ply') || desc.includes('epdm'))     return 85;
    if (desc.includes('felt') && desc.includes('roof'))            return 65;
    if (desc.includes('roof'))                                      return 55;
    if (desc.includes('stone clean'))                               return 35;
    if (desc.includes('brick'))                                     return 95;
    if (desc.includes('block') && desc.includes('pav'))            return 85;
    if (desc.includes('block'))                                     return 42;
    if (desc.includes('scaffold'))                                  return 22;
    if (desc.includes('breather membrane'))                         return 8;
    if (desc.includes('membrane') || desc.includes('dpm'))         return 8;
    if (desc.includes('osb') && desc.includes('sark'))             return 22;
    if (desc.includes('tile batten'))                               return 12;
    if (desc.includes('roof tile') || desc.includes('interlocking')) return 68;
    if (desc.includes('break out') && desc.includes('slab'))       return 85;
    if (desc.includes('concrete') || desc.includes('slab'))        return 78;
    if (desc.includes('paving') || desc.includes('patio'))         return 65;
    if (desc.includes('tarmac'))                                    return 55;
    if (desc.includes('gravel'))                                    return 25;
    if (desc.includes('mist coat'))                                 return 4;
    if (desc.includes('emulsion'))                                  return 6.5;
    if (desc.includes('gloss'))                                     return 12;
    if (desc.includes('masonry paint'))                             return 9;
    if (desc.includes('wallpaper'))                                 return 18;
    if (desc.includes('decoration') || desc.includes('paint'))     return 8.5;
    if (desc.includes('timber treat'))                              return 12;
    if (desc.includes('rewire'))                                    return 85;
    if (desc.includes('retaining'))                                 return 185;
    if (desc.includes('garden wall'))                               return 145;
    return 45; // generic m² fallback
  }

  // Per linear metre
  if (unit === 'm' || unit === 'lm' || unit === 'm¹') {
    if (desc.includes('skirting'))                                   return 18;
    if (desc.includes('cast iron') && desc.includes('gutter'))     return 85;
    if (desc.includes('cast iron') && desc.includes('down'))       return 75;
    if (desc.includes('aluminium') && desc.includes('gutter'))     return 55;
    if (desc.includes('gutter') || desc.includes('fascia'))        return 48;
    if (desc.includes('lead flash') && desc.includes('code 5'))    return 110;
    if (desc.includes('flashing') || desc.includes('lead'))        return 95;
    if (desc.includes('crack stitch') || desc.includes('helical')) return 95;
    if (desc.includes('dpc') && desc.includes('inject'))           return 45;
    if (desc.includes('surface water') && desc.includes('drain'))  return 65;
    if (desc.includes('downpipe') || desc.includes('down pipe'))   return 35;
    if (desc.includes('drainage') || desc.includes('pipe'))        return 125;
    if (desc.includes('mastic') || desc.includes('sealant'))       return 12;
    if (desc.includes('joist'))                                     return 18;
    if (desc.includes('heating') && desc.includes('pipe'))         return 35;
    if (desc.includes('fence') || desc.includes('fencing'))        return 95;
    if (desc.includes('kerb') || desc.includes('edging'))          return 35;
    if (desc.includes('architrave') || desc.includes('dado'))      return 14;
    if (desc.includes('cavity barrier') || desc.includes('firestop')) return 18;
    if (desc.includes('dpc') || desc.includes('damp proof'))       return 7.5;
    if (desc.includes('cavity closer'))                             return 14;
    return 35; // generic linear metre fallback
  }

  // Per m³
  if (unit === 'm³' || unit === 'm3') {
    if (desc.includes('excavat'))                                   return 95;
    if (desc.includes('concrete'))                                  return 185;
    if (desc.includes('fill') || desc.includes('hardcore'))        return 45;
    return 95; // generic m³ fallback
  }

  // Per tonne / kg
  if (unit === 'tonne' || unit === 't' || unit === 'kg') {
    if (desc.includes('steel'))                                     return 3200;
    return 250;
  }

  // Fallback for anything else
  return 500;
}

// Location uplift factors
const LOCATION_FACTORS = {
  'london':         1.20,
  'south_east':     1.15,
  'south_west':     1.05,
  'midlands':       1.07,
  'north_england':  0.97,
  'north_west':     0.98,
  'yorkshire':      0.97,
  'scotland':       1.03,
  'wales':          0.96,
  'ireland':        1.10,
  'default':        1.00,
};

// GBP to EUR conversion — applied ON TOP of the Ireland location factor
// Irish construction rates are already higher (captured by the 1.10 factor)
// but currency conversion means the EUR figure is ~1.17x the GBP figure
const GBP_TO_EUR = 1.17;

// Greater London outward postcode areas: E, EC, N, NW, SE, SW, W, WC (+ TW for the
// Middlesex fringe). The discriminator that makes these safe to match is that a London
// outward code puts a DIGIT immediately after the letters — SW1, SE10, N1, EC1A, W12 —
// whereas every other UK area starting with the same letters has a second letter first:
// SA (Swansea), SN (Swindon), NE (Newcastle), WA (Warrington), EN (Enfield), ST (Stoke).
//
// Testing these as bare substrings (loc.includes('sw')) was matching them INSIDE ordinary
// place names and pricing all of them at London +20%: Swansea and Swindon via 'sw',
// Somerset, Dorset, Selby and Sevenoaks via 'se', Cornwall via 'nw', Aberystwyth via 'tw',
// Ecclesfield via 'ec'. Somerset, Dorset, Cornwall (South West) and Swansea (Wales) are
// listed in this function's own later branches and were unreachable as a result.
const LONDON_POSTCODE = /\b(?:ec|wc|nw|sw|se|tw|w|e|n)\d/;
const LONDON_PLACES = /london|richmond|kingston|wimbledon|croydon/;

function detectLocationFactor(locationStr) {
  if (!locationStr) return { factor: 1.00, label: 'default', isIreland: false };
  const loc = locationStr.toLowerCase();
  // Ireland detection — comprehensive list of Irish counties, cities, and patterns
  const irelandPattern = /dublin|cork|galway|limerick|ireland|waterford|kilkenny|wexford|wicklow|kildare|meath|louth|monaghan|cavan|longford|westmeath|offaly|laois|tipperary|clare|kerry|mayo|sligo|leitrim|roscommon|donegal|carlow|eircode|co\.\s*(dublin|cork|galway|limerick|waterford|kilkenny|wexford|wicklow|kildare|meath|louth|monaghan|cavan|longford|westmeath|offaly|laois|tipperary|clare|kerry|mayo|sligo|leitrim|roscommon|donegal|carlow)|lansborough|athlone|mullingar|tullamore|portlaoise|killarney|tralee|ennis|letterkenny|drogheda|dundalk|navan|naas|newbridge|bray|greystones|swords|malahide|clonmel|carrick|thurles|nenagh|castlebar|ballina|sligo town|boyle|ballinasloe|tuam|loughrea|oranmore/;
  if (irelandPattern.test(loc)) return { factor: 1.10, label: 'Ireland (+10%)', isIreland: true };
  // Named nations before the London postcode test, as defence in depth: an explicit
  // "Cardiff" or "Glasgow" must never be outvoted by a stray postcode-shaped token.
  if (loc.includes('cardiff') || loc.includes('wales') || loc.includes('swansea') || loc.includes('newport')) return { factor: 0.96, label: 'Wales (-4%)', isIreland: false };
  if (loc.includes('edinburgh') || loc.includes('glasgow') || loc.includes('scotland') || loc.includes('aberdeen') || loc.includes('inverness') || loc.includes('dundee') || loc.includes('fife') || loc.includes('st andrews') || loc.includes('stirling') || loc.includes('perth') || loc.includes('falkirk') || loc.includes('paisley') || loc.includes('kilmarnock') || loc.includes('ayr')) return { factor: 1.03, label: 'Scotland (+3%)', isIreland: false };
  if (LONDON_PLACES.test(loc) || LONDON_POSTCODE.test(loc)) return { factor: 1.20, label: 'London/SE (+20%)', isIreland: false };
  if (loc.includes('brighton') || loc.includes('guildford') || loc.includes('oxford') || loc.includes('cambridge') || loc.includes('surrey') || loc.includes('kent') || loc.includes('essex') || loc.includes('hertford') || loc.includes('reading')) return { factor: 1.15, label: 'South East (+15%)', isIreland: false };
  if (loc.includes('bristol') || loc.includes('bath') || loc.includes('exeter') || loc.includes('devon') || loc.includes('somerset') || loc.includes('dorset') || loc.includes('cornwall')) return { factor: 1.05, label: 'South West (+5%)', isIreland: false };
  if (loc.includes('birmingham') || loc.includes('coventry') || loc.includes('leicester') || loc.includes('nottingham') || loc.includes('derby') || loc.includes('northampton') || loc.includes('stoke')) return { factor: 1.07, label: 'Midlands (+7%)', isIreland: false };
  if (loc.includes('manchester') || loc.includes('liverpool') || loc.includes('chester') || loc.includes('lancashire') || loc.includes('cheshire')) return { factor: 0.98, label: 'North West (-2%)', isIreland: false };
  if (loc.includes('leeds') || loc.includes('sheffield') || loc.includes('york') || loc.includes('hull') || loc.includes('bradford')) return { factor: 0.97, label: 'Yorkshire (-3%)', isIreland: false };
  if (loc.includes('newcastle') || loc.includes('sunderland') || loc.includes('durham') || loc.includes('carlisle') || loc.includes('cumbria')) return { factor: 0.97, label: 'North England (-3%)', isIreland: false };
  return { factor: 1.00, label: 'UK average', isIreland: false };
}

/**
 * Cross-validate quantities against each other and AUTO-CORRECT impossible values.
 * Mutates items array in place — caps quantities, removes impossible items.
 * Returns { warnings, corrections } so callers know what changed.
 * This is the last line of defence before pricing.
 */
function crossValidateQuantities(items, projectType, opts = {}) {
  const warnings = [];
  const corrections = [];
  const byKey = {};
  for (const item of items) {
    byKey[item.key] = item;
  }
  // When the user has given us an authoritative floor area via project
  // intake (e.g. "180m² whole house"), use that as the anchor for all
  // quantity caps — don't infer from a 10m² porch slab and then cap
  // whole-house plasterboard to 30m².
  const intakeFloorArea = (opts.floor_area && opts.floor_area > 20) ? opts.floor_area : null;

  // Helper: auto-correct a quantity and log it
  function capQty(item, maxQty, reason) {
    const oldQty = item.qty;
    item.qty = maxQty;
    const msg = `AUTO-CORRECTED: ${item.key} qty ${oldQty} → ${maxQty}. ${reason}`;
    warnings.push(msg);
    corrections.push({ key: item.key, old_qty: oldQty, new_qty: maxQty, reason });
  }

  // Helper: remove an item from the array
  function removeItem(key, reason) {
    const idx = items.findIndex(i => i.key === key);
    if (idx >= 0) {
      const removed = items.splice(idx, 1)[0];
      const msg = `AUTO-REMOVED: ${key} (was qty ${removed.qty}). ${reason}`;
      warnings.push(msg);
      corrections.push({ key, old_qty: removed.qty, new_qty: 0, reason, action: 'removed' });
      delete byKey[key];
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // PROJECT-TYPE FLOOR AREA CAPS — prevent whole-house area being used for extensions
  // ═══════════════════════════════════════════════════════════════════════
  const pType = (projectType || '').toLowerCase();
  const isExtension = pType.includes('extension') || pType.includes('residential_extension');
  const isLoft = pType.includes('loft');
  const isRefurb = pType.includes('refurb') || pType.includes('renovation') ||
    pType.includes('conversion') || pType.includes('fit') || pType.includes('apartment') || pType.includes('flat');

  // Maximum reasonable floor area per project type (single floor).
  // These are outer bounds meant to catch the AI pasting a room-schedule
  // whole-house total (e.g. 300m²) into a slab quantity. They are NOT the
  // typical size — the old 50m² single-storey cap crushed legitimate
  // 90-120m² extensions. Premium/heritage indicators skip the cap entirely.
  const allItemDescs = items.map(i => (i.description || '').toLowerCase()).join(' ');
  const isMultiStorey = pType.includes('two') || pType.includes('2') || allItemDescs.includes('two storey') || allItemDescs.includes('first floor');
  const isHMO = pType.includes('hmo') || allItemDescs.includes('hmo') || allItemDescs.includes('house in multiple');
  const isCombined = (isExtension && isLoft) || (isExtension && isRefurb) || isHMO;
  const hasPremium = /\b(heritage|listed|grade\s*(i|ii|1|2)|premium|high[\s-]?end|bespoke|traditional|period|conservation|cottage|aga\b|liscannor|natural\s+stone)\b/i.test(pType + ' ' + allItemDescs);
  const defaultMaxFloorArea = (isHMO || hasPremium) ? null : isCombined ? 220 : isLoft ? 100 : isExtension ? (isMultiStorey ? 200 : 120) : null;
  // If the user confirmed a larger floor area via intake, trust it outright —
  // allow up to 110% as tolerance for AI measurement noise.
  const maxFloorArea = (intakeFloorArea && defaultMaxFloorArea)
    ? Math.max(defaultMaxFloorArea, Math.ceil(intakeFloorArea * 1.1))
    : defaultMaxFloorArea;

  if (maxFloorArea) {
    // Cap concrete slab to max floor area for extensions
    const slabKeys = ['concrete_slab_150mm', 'concrete_slab_100mm'];
    for (const sk of slabKeys) {
      const slab = byKey[sk];
      if (slab && slab.qty > maxFloorArea) {
        capQty(slab, maxFloorArea, `${isExtension ? 'Extension' : 'Loft'} slab capped to max ${maxFloorArea}m² — was ${slab.qty}m² (likely includes existing house area from room schedule)`);
      }
    }

    // Cap all area-dependent ground floor items
    const areaKeys = ['pir_insulation_under_slab', 'dpm_1200g', 'hardcore_fill', 'screed_sand_cement_75mm', 'screed_ufh_75mm'];
    for (const ak of areaKeys) {
      const aItem = byKey[ak];
      if (aItem && aItem.qty > maxFloorArea * 1.1) {
        capQty(aItem, maxFloorArea, `Capped to match extension slab area ${maxFloorArea}m²`);
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // REFURBISHMENT / APARTMENT FLOOR AREA CAPS
  // For refurbs there is no concrete slab to anchor floor area.
  // Infer floor area from the smallest credible area-based item and cap others.
  // Prevents room schedule total (e.g. 309m² across both floors) being used
  // for single-floor items like flooring, ceilings, and electrical.
  // ═══════════════════════════════════════════════════════════════════════
  if (isRefurb && !isExtension && !isLoft) {
    // Collect all area-based items to infer actual floor area
    const areaItemKeys = [
      'plasterboard_skim_walls', 'plasterboard_ceilings', 'screed_sand_cement_75mm',
      'screed_ufh_75mm', 'laminate_flooring', 'engineered_timber_flooring',
      'carpet_supply_fit', 'vinyl_flooring', 'ceramic_floor_tiles', 'porcelain_floor_tiles',
    ];
    // Items where qty represents floor area (not wall area)
    const floorItemKeys = [
      'plasterboard_ceilings', 'screed_sand_cement_75mm', 'screed_ufh_75mm',
      'laminate_flooring', 'engineered_timber_flooring', 'carpet_supply_fit',
      'vinyl_flooring', 'ceramic_floor_tiles', 'porcelain_floor_tiles',
    ];

    // Find the most reliable floor area estimate from floor-area items
    const floorAreas = [];
    for (const fk of floorItemKeys) {
      const item = byKey[fk];
      if (item && item.qty > 0) floorAreas.push(item.qty);
    }

    // Also check custom items that are per-m² and clearly area-based
    for (const item of items) {
      if (item.unit === 'm²' && item.qty > 20) {
        const desc = (item.description || '').toLowerCase();
        if (desc.includes('floor') || desc.includes('ceiling')) {
          floorAreas.push(item.qty);
        }
      }
    }

    if (floorAreas.length >= 2) {
      // Sort areas — the median is likely the actual floor area
      floorAreas.sort((a, b) => a - b);
      const medianFloor = floorAreas[Math.floor(floorAreas.length / 2)];

      // If any area-based items are more than 2x the median floor area, they probably
      // include room schedule totals from multiple floors or existing+proposed areas
      const maxReasonableArea = medianFloor * 2.2; // generous 2.2x for walls being more than floors

      // Cap wall plasterboard: walls can be up to ~3x floor area (perimeter × height)
      // but not 4-5x which means room schedule confusion
      const plasterWalls2 = byKey['plasterboard_skim_walls'];
      if (plasterWalls2 && plasterWalls2.qty > medianFloor * 3.5) {
        capQty(plasterWalls2, Math.round(medianFloor * 3),
          `Refurb plasterboard capped: was ${plasterWalls2.qty}m² but floor area ~${Math.round(medianFloor)}m² — walls cannot exceed ~3× floor area`);
      }

      // Cap ceiling to ~floor area
      const ceilings2 = byKey['plasterboard_ceilings'];
      if (ceilings2 && ceilings2.qty > medianFloor * 1.3) {
        capQty(ceilings2, Math.round(medianFloor * 1.1),
          `Refurb ceiling capped to ~floor area (${Math.round(medianFloor)}m²)`);
      }

      // Cap any custom per-m² items that look like they used total room schedule
      for (const item of items) {
        if (item.unit === 'm²' && item.qty > maxReasonableArea) {
          const desc = (item.description || '').toLowerCase();
          const isWallItem = desc.includes('wall') || desc.includes('plaster') || desc.includes('dry') || desc.includes('skim');
          const maxForItem = isWallItem ? medianFloor * 3 : medianFloor * 1.3;
          if (item.qty > maxForItem) {
            capQty(item, Math.round(maxForItem),
              `Refurb area cap: ${item.key || 'custom item'} was ${item.qty}m² but apartment/floor area ~${Math.round(medianFloor)}m². Likely room schedule total used instead of actual working area`);
          }
        }
      }
    }
  }

  // Get total floor area. Prefer the intake-provided value (user-confirmed whole
  // area) over the slab, which for refurb+extension projects is only the new
  // extension footprint and would over-cap whole-house items.
  const slabItem = byKey['concrete_slab_150mm'] || byKey['concrete_slab_100mm'];
  const floorArea = intakeFloorArea || (slabItem ? slabItem.qty : null);

  // For extensions, also cap total wall area based on reasonable perimeter
  // A two-storey extension has ~30-40m perimeter × ~5m height = 150-200m² max wall area
  if (isExtension && floorArea && floorArea > 0) {
    const maxExtWallArea = floorArea * 4; // generous: 4× floor area for all wall surfaces
    const wallKeys = ['brick_outer_leaf', 'blockwork_inner_leaf_100mm', 'cavity_insulation_eps'];
    for (const wk of wallKeys) {
      const wItem = byKey[wk];
      if (wItem && wItem.qty > maxExtWallArea) {
        capQty(wItem, Math.round(maxExtWallArea), `Wall area capped to ${Math.round(maxExtWallArea)}m² (4× extension floor area ${floorArea}m²). Was ${wItem.qty}m² — likely includes existing house walls`);
      }
    }
  }

  if (floorArea && floorArea > 0) {
    const expectedPerimeter = 4 * Math.sqrt(floorArea);
    const maxWallArea = expectedPerimeter * 2.7 * 3; // 3x for generous margin

    // Auto-cap brick outer leaf
    const brickOuter = byKey['brick_outer_leaf'];
    if (brickOuter && brickOuter.qty > maxWallArea) {
      capQty(brickOuter, Math.round(maxWallArea), `Max wall area for ${floorArea}m² floor = ~${Math.round(maxWallArea)}m²`);
    }

    // Auto-cap blockwork inner leaf
    const blockInner = byKey['blockwork_inner_leaf_100mm'];
    if (blockInner && blockInner.qty > maxWallArea) {
      capQty(blockInner, Math.round(maxWallArea), `Max wall area for ${floorArea}m² floor = ~${Math.round(maxWallArea)}m²`);
    }

    // Auto-cap roof structure to 2x floor area
    const roofItem = byKey['roof_structure_cut_timber'];
    if (roofItem && roofItem.qty > floorArea * 2) {
      const capped = Math.round(floorArea * 1.3);
      capQty(roofItem, capped, `Roof capped to ${floorArea}m² × 1.3 pitch factor. Was >2x floor area`);
    }

    // Auto-cap scaffolding
    const scaffItem = byKey['scaffolding'] || byKey['scaffolding_two_storey'];
    if (scaffItem) {
      const expectedScaff = expectedPerimeter * 3;
      if (scaffItem.qty > expectedScaff * 3) {
        capQty(scaffItem, Math.round(expectedScaff * 1.5), `Scaffolding capped to elevation area ~${Math.round(expectedScaff * 1.5)}m²`);
      }
    }

    // Auto-cap plasterboard walls
    const plasterWalls = byKey['plasterboard_skim_walls'];
    if (plasterWalls && plasterWalls.qty > maxWallArea * 1.5) {
      capQty(plasterWalls, Math.round(maxWallArea * 1.2), `Plasterboard capped to ${Math.round(maxWallArea * 1.2)}m²`);
    }

    // Auto-cap ceiling area to 1.3x floor area
    const ceilingItem = byKey['plasterboard_ceilings'];
    if (ceilingItem && ceilingItem.qty > floorArea * 1.3) {
      capQty(ceilingItem, Math.round(floorArea * 1.1), `Ceiling capped to ~floor area (${Math.round(floorArea * 1.1)}m²)`);
    }
  }

  // Cavity wall ties: cap to 4 per m² of brickwork
  const tiesItem = byKey['cavity_wall_ties_ss'];
  const brickItem = byKey['brick_outer_leaf'];
  if (tiesItem && brickItem && tiesItem.qty > brickItem.qty * 6) {
    capQty(tiesItem, Math.round(brickItem.qty * 4), `Cavity ties capped to 4/m² × ${brickItem.qty}m² brickwork`);
  }

  // Cavity insulation: cap to match outer leaf
  const cavInsItem = byKey['cavity_insulation_eps'];
  if (cavInsItem && brickItem && cavInsItem.qty > brickItem.qty * 1.15) {
    capQty(cavInsItem, brickItem.qty, `Cavity insulation matched to brick outer leaf ${brickItem.qty}m²`);
  }

  // Inner leaf: cap to match outer leaf
  const blockItem = byKey['blockwork_inner_leaf_100mm'];
  if (blockItem && brickItem && blockItem.qty > brickItem.qty * 1.2) {
    capQty(blockItem, brickItem.qty, `Inner leaf matched to outer leaf ${brickItem.qty}m²`);
  }

  // DPM, insulation, hardcore: cap to match slab area
  const slabForDpm = byKey['concrete_slab_150mm'] || byKey['concrete_slab_100mm'];
  if (slabForDpm) {
    const dpmItem = byKey['dpm_1200g'];
    if (dpmItem && dpmItem.qty > slabForDpm.qty * 1.15) {
      capQty(dpmItem, slabForDpm.qty, `DPM matched to slab area ${slabForDpm.qty}m²`);
    }
    const pirItem = byKey['pir_insulation_under_slab'];
    if (pirItem && pirItem.qty > slabForDpm.qty * 1.15) {
      capQty(pirItem, slabForDpm.qty, `PIR insulation matched to slab area ${slabForDpm.qty}m²`);
    }
    const hardcoreItem = byKey['hardcore_fill'];
    if (hardcoreItem && hardcoreItem.qty > slabForDpm.qty * 1.15) {
      capQty(hardcoreItem, slabForDpm.qty, `Hardcore matched to slab area ${slabForDpm.qty}m²`);
    }
  }

  // Slab demolition: cap to new slab area + reasonable margin
  // If break_out_existing_slab is much larger than the new slab, the extraction
  // likely confused total house area with extension area
  const breakOutSlab = byKey['break_out_existing_slab'];
  const newSlabForDemo = byKey['concrete_slab_150mm'] || byKey['concrete_slab_100mm'];
  if (breakOutSlab && newSlabForDemo) {
    // For extensions, slab demolition should not exceed 2x the new slab area
    // (allows for opening up existing rooms adjacent to extension + garage etc.)
    const maxDemoArea = newSlabForDemo.qty * 2;
    if (breakOutSlab.qty > maxDemoArea && breakOutSlab.qty > 80) {
      capQty(breakOutSlab, Math.round(maxDemoArea),
        `Slab demolition capped to 2× new slab area (${newSlabForDemo.qty}m²). Was ${breakOutSlab.qty}m² — likely includes existing house area not being demolished`);
    }
  }

  // Foundation excavation: cap to 1.5x concrete volume
  const excItem = byKey['excavation_strip_foundation'];
  const concItem = byKey['concrete_strip_foundation'];
  if (excItem && concItem && excItem.qty > concItem.qty * 2) {
    capQty(excItem, Math.round(concItem.qty * 1.5 * 10) / 10, `Excavation capped to 1.5× concrete volume (${concItem.qty}m³)`);
  }

  // ═══════════════════════════════════════════════════════════════════════
  // ELECTRICAL: HARD CAP at max per circuit type (#1 source of over-pricing)
  // ═══════════════════════════════════════════════════════════════════════
  // HMO/multi-unit projects need more circuits than a single residential extension
  const elecMax = isHMO || isCombined ? { light: 6, power: 6, fix: 4, cu: 2, smoke: 2 } : { light: 2, power: 2, fix: 2, cu: 1, smoke: 1 };
  const elecCaps = [
    { key: 'lighting_installation', max: elecMax.light, label: 'Lighting circuits' },
    { key: 'power_sockets_circuit', max: elecMax.power, label: 'Power circuits' },
    { key: 'first_fix_electrical', max: elecMax.fix, label: 'First fix electrical' },
    { key: 'second_fix_electrical', max: elecMax.fix, label: 'Second fix electrical' },
    { key: 'consumer_unit_upgrade', max: elecMax.cu, label: 'Consumer unit upgrade' },
    { key: 'smoke_heat_detection', max: elecMax.smoke, label: 'Smoke/heat detection' },
  ];
  for (const ec of elecCaps) {
    const item = byKey[ec.key];
    if (item && item.qty > ec.max) {
      capQty(item, ec.max, `${ec.label} capped at ${ec.max} — per CIRCUIT not per room`);
    }
  }

  // Also catch non-standard electrical keys the AI might use (e.g. 'new_power_circuit',
  // 'power_circuit_ground_floor') that bypass the exact-key caps above.
  // Any Item-based electrical item with qty > max should be capped.
  for (const item of items) {
    if (item.removed) continue;
    const k = (item.key || '').toLowerCase();
    const d = (item.description || '').toLowerCase();
    const isElecItem = (k.includes('power_circuit') || k.includes('lighting_circuit') ||
      k.includes('electrical_circuit') || k.includes('new_power') ||
      (k.includes('circuit') && (d.includes('socket') || d.includes('power') || d.includes('lighting'))));
    if (isElecItem && (item.unit === 'Item' || item.unit === 'Nr') && !byKey[item.key + '_capped']) {
      // Skip if already handled by exact-key caps above
      const alreadyCapped = elecCaps.some(ec => ec.key === item.key);
      if (!alreadyCapped && item.qty > elecMax.power) {
        capQty(item, elecMax.power, `Electrical circuit '${item.key}' capped at ${elecMax.power} — per CIRCUIT not per socket/room`);
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // ELECTRICAL: Per-m² rate cap for extensions and refurbishments
  // full_electrical_rewire at £85/m² is for WHOLE HOUSE rewires.
  // Extensions should use circuit-based pricing (£4,000-£6,000 total).
  // If a per-m² electrical item × floor area exceeds reasonable total, cap it.
  // ═══════════════════════════════════════════════════════════════════════
  const elecPerM2Keys = ['full_electrical_rewire', 'full_electrical_installation',
    'custom_electrical_installation'];
  for (const ek of elecPerM2Keys) {
    const elecItem = byKey[ek];
    if (elecItem && elecItem.unit === 'm²') {
      // For extensions: cap total electrical to £6,000 (typical 1-2 circuit extension)
      if ((isExtension || isLoft) && floorArea && floorArea > 0) {
        const maxElecTotal = 6000;
        const elecTotal = elecItem.qty * (elecItem.override_rate || 85);
        if (elecTotal > maxElecTotal) {
          const cappedQty = Math.round(maxElecTotal / 85);
          capQty(elecItem, cappedQty,
            `Extension electrical capped: ${elecItem.qty}m² × £85 = £${Math.round(elecTotal)} exceeds £${maxElecTotal} typical for extension. Use circuit-based pricing instead`);
        }
      }
      // For all projects: cap per-m² electrical rate at £65/m² max
      // £85/m² is for complex whole-house rewires; most projects should be lower
      if (elecItem.qty > 200) {
        capQty(elecItem, Math.min(elecItem.qty, 200),
          `Electrical per-m² area capped at 200m² — larger areas should use circuit-based pricing`);
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // ROOF: Remove duplicate structural items (mutually exclusive)
  // ═══════════════════════════════════════════════════════════════════════
  const atticTrusses = byKey['attic_trusses_prefab'];
  const cutTimberRoof = byKey['roof_structure_cut_timber'];
  if (atticTrusses && cutTimberRoof) {
    removeItem('roof_structure_cut_timber', 'Mutually exclusive with attic_trusses_prefab');
  }

  // ═══════════════════════════════════════════════════════════════════════
  // STAIRCASE: Remove if not needed (small extensions use existing stairs)
  // ═══════════════════════════════════════════════════════════════════════
  const staircaseItem = byKey['staircase'];
  if (staircaseItem && floorArea && floorArea < 60) {
    removeItem('staircase', `Extension is only ${floorArea}m² — most use existing staircase`);
    if (byKey['stair_opening_formation']) {
      removeItem('stair_opening_formation', 'Staircase removed — opening not needed either');
    }
  }
  // Cap staircase qty to 1 in any case
  if (byKey['staircase'] && byKey['staircase'].qty > 1) {
    capQty(byKey['staircase'], 1, 'Only 1 staircase needed per project');
  }

  // Cap stair openings — max 3 even for large projects (ground→first, first→loft, basement)
  if (byKey['stair_opening_formation'] && byKey['stair_opening_formation'].qty > 3) {
    capQty(byKey['stair_opening_formation'], 2, 'Stair openings capped at 2 — one per floor transition');
  }

  // Cap internal doors — max depends on project size
  const maxDoors = isHMO ? 30 : isCombined ? 20 : 12;
  for (const dk of ['internal_door_painted_solid_core', 'internal_door_glazed', 'internal_door_standard']) {
    const doorItem = byKey[dk];
    if (doorItem && doorItem.qty > maxDoors) {
      capQty(doorItem, maxDoors, `Internal doors capped at ${maxDoors} for ${isHMO ? 'HMO' : 'residential'} project`);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // FIT-OUTS: Cap kitchen/bathroom quantities
  // HMO/multi-unit projects legitimately need more kitchens and bathrooms
  // ═══════════════════════════════════════════════════════════════════════
  const fitoutMax = isHMO ? { kitchen: 6, bathroom: 8, shower: 8, wc: 4 } : { kitchen: 2, bathroom: 3, shower: 3, wc: 2 };
  const fitoutCaps = [
    { key: 'kitchen_fitout_mid', max: fitoutMax.kitchen },
    { key: 'kitchen_fitout_high', max: fitoutMax.kitchen },
    { key: 'bathroom_fitout_mid', max: fitoutMax.bathroom },
    { key: 'bathroom_fitout_high', max: fitoutMax.bathroom },
    { key: 'shower_room_fitout', max: fitoutMax.shower },
    { key: 'wc_cloakroom_fitout', max: fitoutMax.wc },
  ];
  for (const fc of fitoutCaps) {
    const item = byKey[fc.key];
    if (item && item.qty > fc.max) {
      capQty(item, fc.max, `${fc.key} capped at ${fc.max} for ${isHMO ? 'HMO' : 'residential'}`);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // VELUX/ROOF WINDOWS: Cap total to reasonable count
  // ═══════════════════════════════════════════════════════════════════════
  const veluxKeys = ['velux_skylight_780x980', 'velux_skylight_940x1178', 'velux_skylight_940x978',
    'velux_balcony_940x2520', 'custom_velux_940x1178', 'custom_velux_balcony', 'motorised_rooflight'];
  let totalVelux = 0;
  for (const vk of veluxKeys) {
    if (byKey[vk]) totalVelux += byKey[vk].qty;
  }
  if (totalVelux > 6) {
    // Scale each Velux item proportionally to bring total to 6
    const veluxScale = 6 / totalVelux;
    for (const vk of veluxKeys) {
      if (byKey[vk] && byKey[vk].qty > 0) {
        const newQty = Math.max(1, Math.round(byKey[vk].qty * veluxScale));
        if (newQty < byKey[vk].qty) {
          capQty(byKey[vk], newQty, `Total Velux/roof windows was ${totalVelux} — capped proportionally to max 6 total`);
        }
      }
    }
  }

  // Count windows and doors — warn if suspiciously few
  if (floorArea && floorArea > 20) {
    const windowDoorItems = items.filter(i =>
      i.key && (i.key.includes('window') || i.key.includes('door') || i.key.includes('bifold') || i.key.includes('vent_panel'))
    );
    if (windowDoorItems.length < 3) {
      warnings.push(`Only ${windowDoorItems.length} window/door items for ${floorArea}m² floor area. Most projects have at least 4-6 openings.`);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // EXTERNAL WORKS / LANDSCAPING: Cap quantities for residential projects
  // AI often hallucinates huge quantities (e.g. 3000 "items" of landscaping)
  // ═══════════════════════════════════════════════════════════════════════
  for (const item of items) {
    if (item.removed) continue;
    const k = (item.key || '').toLowerCase();
    const d = (item.description || '').toLowerCase();
    const isLandscape = k.includes('landscap') || k.includes('topsoil') || k.includes('seeding') ||
      k.includes('planting') || k.includes('hedging') || k.includes('fencing') || k.includes('boundary') ||
      (d.includes('landscap') && item.unit === 'Item');
    const isDriveway = k.includes('driveway') || k.includes('tarmac') || k.includes('paving') || k.includes('gravel');
    if (isLandscape && item.unit === 'Item' && item.qty > 5) {
      capQty(item, 1, `Landscaping '${item.key}' capped to 1 lump sum — qty ${item.qty} was likely a currency value or error`);
    } else if (isLandscape && item.unit === 'm²' && item.qty > 500) {
      capQty(item, Math.min(item.qty, 500), `Landscaping area capped at 500m² — residential dwelling`);
    } else if (isLandscape && item.unit === 'm' && item.qty > 300) {
      capQty(item, Math.min(item.qty, 200), `Landscaping linear metres capped at 200m — residential boundary`);
    } else if (isDriveway && item.unit === 'm²' && item.qty > 200) {
      capQty(item, Math.min(item.qty, 200), `Driveway area capped at 200m² — residential dwelling`);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // CURRENCY-AS-QUANTITY DETECTION
  // AI sometimes puts price values as quantities (e.g. building control
  // fees £450 → qty 450, heating £4200 → qty 4200). For lump-sum items
  // (unit=Item/Nr), quantities >10 are suspicious for most building elements.
  // ═══════════════════════════════════════════════════════════════════════
  const lumpSumKeys = [
    'building_control_fees', 'planning_fees', 'structural_engineer_fees',
    'warranty_certificate', 'party_wall_surveyor', 'garage_construction',
    'heating_system', 'boiler_installation', 'solar_panels', 'heat_pump',
    'septic_tank', 'treatment_system', 'radon_sump', 'radon_barrier',
  ];
  for (const item of items) {
    if (item.removed) continue;
    const isLumpSum = (item.unit === 'Item' || item.unit === 'Nr');
    const k = (item.key || '').toLowerCase();
    const isKnownLumpSum = lumpSumKeys.some(lsk => k.includes(lsk));
    // Known lump-sum items should never have qty > 5
    if (isKnownLumpSum && item.qty > 5) {
      capQty(item, 1, `'${item.key}' is a lump sum item — qty ${item.qty} was likely a currency value entered as quantity`);
    }
    // Any Item/Nr with qty > 100 is very suspicious for residential projects
    if (isLumpSum && item.qty > 100 && !isHMO) {
      const d = (item.description || '').toLowerCase();
      // Exclude genuinely high-qty items like tiles, bricks (these should be m²/m³ not Item)
      if (!d.includes('tile') && !d.includes('brick') && !d.includes('block') && !d.includes('socket') && !d.includes('fixing')) {
        capQty(item, 1, `Qty ${item.qty} for '${item.key}' (unit: Item) looks like a currency value — capped to 1 lump sum`);
      }
    }
  }

  return { warnings, corrections };
}

/**
 * Detect duplicate and overlapping items that would cause double-counting.
 * Returns warnings for any items that conflict.
 */
function detectDuplicatesAndOverlaps(items) {
  const warnings = [];
  const keysToRemove = new Set();

  // Define conflict groups — if lump-sum fitout present, remove individual items that overlap
  const conflictRules = [
    { group: ['kitchen_fitout_mid', 'kitchen_fitout_high'], conflicts_with_desc: ['worktop', 'kitchen unit', 'kitchen cabinet', 'splashback', 'kitchen appliance'], conflicts_with_keys: [], label: 'kitchen fit-out' },
    { group: ['bathroom_fitout_mid', 'bathroom_fitout_high'], conflicts_with_desc: ['sanitaryware', 'bath ', 'basin', 'wc ', 'toilet', 'shower valve', 'bathroom tap'], conflicts_with_keys: [], label: 'bathroom fit-out' },
    { group: ['shower_room_fitout'], conflicts_with_desc: ['shower valve', 'shower screen', 'shower tray'], conflicts_with_keys: [], label: 'shower room fit-out' },
    { group: ['wc_cloakroom_fitout'], conflicts_with_desc: ['cloakroom basin', 'cloakroom wc'], conflicts_with_keys: [], label: 'WC/cloakroom fit-out' },
    // The lump decoration item supersedes every finer decoration key (walls,
    // ceilings AND the surface-split joinery keys), so a bill never carries both
    // the lump and the itemised version. Note: the removal engine protects keys
    // that are a `group` anchor anywhere, so the split keys deliberately are NOT
    // group anchors in any rule — that keeps them removable here. gloss_woodwork
    // vs the splits (the model emitting both) is steered by the prompt, which
    // says to use the surface splits INSTEAD of gloss_woodwork.
    { group: ['internal_decorations'], conflicts_with_desc: [], conflicts_with_keys: ['mist_coat', 'emulsion_walls_2coat', 'emulsion_ceiling', 'gloss_woodwork', 'decorate_skirting', 'decorate_architrave', 'decorate_door', 'decorate_window_timber', 'decorate_staircase', 'decorate_joinery_sundry'], label: 'decoration' },
    { group: ['full_electrical_rewire'], conflicts_with_desc: [], conflicts_with_keys: ['first_fix_electrical', 'second_fix_electrical', 'electrical_rewire_room'], label: 'electrical' },
  ];

  const presentKeys = new Set(items.map(i => i.key));

  for (const rule of conflictRules) {
    const hasGroup = rule.group.some(k => presentKeys.has(k));
    if (!hasGroup) continue;

    // Remove conflicting individual keys when lump-sum exists
    if (rule.conflicts_with_keys) {
      const conflicting = rule.conflicts_with_keys.filter(k => presentKeys.has(k));
      if (conflicting.length > 0) {
        conflicting.forEach(k => keysToRemove.add(k));
        warnings.push(`Double-count in ${rule.label}: removed individual items (${conflicting.join(', ')}) — lump-sum fit-out already covers these.`);
      }
    }

    // Remove items whose description matches conflict patterns
    if (rule.conflicts_with_desc) {
      for (const item of items) {
        const desc = (item.description || '').toLowerCase();
        const match = rule.conflicts_with_desc.find(d => desc.includes(d));
        if (match && !rule.group.includes(item.key)) {
          keysToRemove.add(item.key);
          warnings.push(`Double-count in ${rule.label}: removed "${item.key}" (contains "${match}") — lump-sum fit-out already covers this.`);
        }
      }
    }
  }

  // Check for exact duplicate keys (same key appearing multiple times — usually wrong)
  const keyCounts = {};
  for (const item of items) {
    keyCounts[item.key] = (keyCounts[item.key] || 0) + 1;
  }
  for (const [key, count] of Object.entries(keyCounts)) {
    // Some keys legitimately appear multiple times (e.g. different rooms)
    if (count > 1 && !['internal_door_painted_solid_core', 'internal_door_glazed', 'upvc_window_standard', 'upvc_window_small', 'upvc_window_large', 'window_obscure_small', 'window_obscure_standard', 'radiator_double_panel', 'radiator_single_panel', 'extract_fans', 'skip_hire_8yd', 'soft_strip_room', 'electrical_rewire_room'].includes(key)) {
      if (count > 2) {
        warnings.push(`Key "${key}" appears ${count} times — likely duplicated. Review and merge if same element.`);
      }
    }
  }

  // Actually remove the conflicting items from the array
  if (keysToRemove.size > 0) {
    const removedCount = keysToRemove.size;
    for (let i = items.length - 1; i >= 0; i--) {
      if (keysToRemove.has(items[i].key) && !conflictRules.some(r => r.group.includes(items[i].key))) {
        items.splice(i, 1);
      }
    }
    console.log(`[Pricer] Auto-removed ${removedCount} double-counted items: ${[...keysToRemove].join(', ')}`);
  }

  return warnings;
}

/**
 * Detect project type from items to adjust validation behaviour.
 * Returns a type string so we know whether to apply residential extension caps.
 */
function detectProjectType(items) {
  const keys = new Set(items.map(i => i.key));
  const allDescs = items.map(i => (i.description || '').toLowerCase()).join(' ');

  // Infrastructure / utility project — ESB ducts, cable runs, meter pillars
  if (allDescs.includes('esb') || allDescs.includes('cable duct') || allDescs.includes('mini pillar') ||
      allDescs.includes('metering') || allDescs.includes('electrical supply') || allDescs.includes('duct installation') ||
      allDescs.includes('trench excav') || allDescs.includes('tracer wire')) {
    return 'infrastructure';
  }

  // Refurbishment — dominated by strip-out, rewire, replaster, decoration
  const stripOutCount = items.filter(i => i.key && i.key.startsWith('strip_out')).length;
  const refurbKeys = ['full_electrical_rewire', 'electrical_rewire_room', 'lime_mortar_repointing', 'lime_plaster_walls',
    'sash_window_overhaul', 'sash_window_replacement', 'damp_proofing_tanking', 'timber_treatment_spray'];
  const hasRefurbItems = refurbKeys.some(k => keys.has(k));
  if (stripOutCount >= 3 || hasRefurbItems) return 'refurbishment';

  // Commercial — larger scale, no residential fit-outs
  if (allDescs.includes('school') || allDescs.includes('office') || allDescs.includes('commercial') ||
      allDescs.includes('hospital') || allDescs.includes('church') || allDescs.includes('hotel')) {
    return 'commercial';
  }

  // New build dwelling — has full foundations, external walls, roof, AND garage/septic/radon (not just extension)
  const newBuildIndicators = ['garage_construction', 'radon_sump', 'radon_barrier', 'septic_tank',
    'treatment_system', 'heat_pump', 'solar_panels', 'percolation_area'];
  const hasNewBuildItems = newBuildIndicators.some(k => keys.has(k));
  const isNewBuildDesc = allDescs.includes('new build') || allDescs.includes('new dwelling') ||
    allDescs.includes('new house') || allDescs.includes('detached dwelling');
  if ((hasNewBuildItems || isNewBuildDesc) && (keys.has('concrete_slab_150mm') || keys.has('excavation_strip_foundation'))) {
    return 'new_build';
  }

  // Has slab/foundation = likely residential extension
  if (keys.has('concrete_slab_150mm') || keys.has('concrete_slab_100mm') || keys.has('excavation_strip_foundation')) {
    return 'residential_extension';
  }

  return 'general';
}


// ═══════════════════════════════════════════════════════════════════════
// BUILDING CLASS DETECTION
//
// Separate from detectProjectType() on purpose. That function answers "what
// shape of work is this?" (extension / refurb / new build) and drives the rate
// ladder. This one answers a different and, as it turns out, more dangerous
// question: "is this building the kind of building the rate library was built
// for?"
//
// It exists because of a delivered bill. A 470 m2 sports-club pavilion —
// commercial ventilation, a cafe kitchen, changing rooms, IPS panelling,
// accessible WCs — was priced as a domestic extension. detectProjectType()
// returned 'general', the cost/m2 cap read the 250 m2 slab line as the floor
// area, and the residential ceiling of GBP 2,800/m2 rescaled EVERY rate in the
// bill by 0.3198 so the total would land on 250 x 2,800 = GBP 700,000. The
// client received a bill in which not one of 114 rates was the rate anyone had
// worked out, and the arithmetic reconciled perfectly.
//
// The residential caps are correct for residential work and catastrophic
// outside it, so they must not fire on a building the library does not cover.
// Pure function, no requires (locked by a test).
// ═══════════════════════════════════════════════════════════════════════

// Building TYPE words. A pavilion, a school or a ward is not a house, whatever
// else the takeoff says.
// Ordered most specific first, because the FIRST match names the sector. A bar,
// a cafe and a function room are rooms inside other buildings at least as often
// as they are the building — a cricket pavilion with a bar in it is sports work,
// not hospitality, and calling it hospitality is a worse answer than none.
const NON_RESIDENTIAL_BUILDING = [
  ['sports', /\bpavilion\b|\bclubhouse\b|\bclub house\b|\bsports\b|\bchanging room|\bleisure centre\b|\bgymnasium\b|\bcricket club\b|\bfootball club\b|\brugby club\b|\btennis club\b|\bbowls club\b/],
  ['school', /\bschool\b|\bclassroom\b|\bcollege\b|\buniversity\b|\bnursery\b|\bcampus\b/],
  ['healthcare', /\bhospital\b|\bclinic\b|\bsurgery\b|\bcare home\b|\bhealthcare\b|\bward\b|\bdental\b/],
  ['community', /\bcommunity (?:centre|center|hall)\b|\bvillage hall\b|\bchurch\b|\bchapel\b|\bmosque\b|\bsynagogue\b|\blibrary\b|\bmuseum\b|\bscout hut\b/],
  ['office', /\boffices?\b|\bretail\b|\bshopfit|\bwarehouse\b|\bindustrial\b|\bfactory\b/],
  ['hospitality', /\bhotel\b|\brestaurant\b|\bpublic house\b|\bcaf[eé]\b|\bbar\b(?!\s*(?:reinforc|mesh|chair))|\bfunction room\b/],
];

// Building ELEMENTS that effectively never appear in a domestic job. These
// carry more weight than a stray type word because they are measured items:
// somebody took them off a real commercial drawing.
const NON_RESIDENTIAL_ELEMENT = [
  ['ips_panelling', /\bips\b.*panel|panel.*\bips\b|hygienic (?:wall )?(?:panel|clad)|altro.*(?:whiterock|wall)/],
  ['cubicles', /toilet cubicle|shower cubicle|changing cubicle|\bcubicles?\b/],
  ['doc_m', /\bdoc\s*m\b|doc-m pack|accessible wc|disabled wc|ambulant/],
  ['commercial_glazing', /curtain wall|\bshopfront\b|commercial (?:glazing|window|door)|structural glazing/],
  ['commercial_hvac', /\bhrvu\b|\bahu\b|air handling unit|heat[- ]recovery unit|\bvrf\b|\bvrv\b|fan coil|extract canopy|kitchen canopy/],
  ['life_safety', /\bdry riser\b|\bwet riser\b|\bsprinkler\b|smoke (?:vent|extract)|\bl1\b fire alarm|mansafe|fall restraint|refuge point/],
  ['commercial_fitout', /\blockers?\b|vanity trough|raised access floor|suspended ceiling grid|ironmongery schedule|\bvending\b|servery|commercial kitchen/],
  ['commercial_power', /three[- ]phase|\btp&n\b|\bmccb\b|distribution board.*\bdb\d|\bups\b|generator set/],
];

// Weak markers. "Commercial" appears in domestic specifications often enough
// ("commercial-grade ironmongery") that it can corroborate a classification but
// must never make one on its own, and must never name the sector — a pavilion
// labelled 'office' because one line said "commercial" is a worse answer than
// no label at all.
const WEAK_NON_RESIDENTIAL = /\bcommercial\b|\bnon[- ]domestic\b|\bemployer'?s requirements\b|\bmain contractor\b/;

// Words that pull the other way — an unambiguously domestic takeoff.
const RESIDENTIAL_SIGNAL = /\ben[- ]?suite\b|\bloft conversion\b|\bdormer\b|\bbungalow\b|\bsemi[- ]detached\b|\bterraced? house\b|\bdetached (?:house|dwelling)\b|\bdwelling\b|\bhomeowner\b|\bfamily home\b|\bmaster bedroom\b/;

/**
 * Classify the building a takeoff describes.
 *
 * Deliberately biased toward NOT claiming residential. 'unknown' preserves the
 * historic behaviour (residential caps apply); only a positive non-residential
 * finding switches them off. That way this can never quietly disable a guard on
 * the domestic work the library was built for.
 *
 * @param {Array}  items           locked takeoff items
 * @param {string} projectTypeStr  free-text project type / job title
 * @returns {{klass:string, sector:string|null, confidence:string, signals:string[], residential:boolean}}
 */
function detectBuildingClass(items, projectTypeStr) {
  const corpus = [
    String(projectTypeStr || ''),
    ...(Array.isArray(items) ? items : []).map((i) => (i && (i.description || i.key)) || ''),
  ].join(' \n ').toLowerCase();

  const signals = [];
  let sector = null;
  for (const [name, re] of NON_RESIDENTIAL_BUILDING) {
    if (re.test(corpus)) { signals.push('building:' + name); if (!sector) sector = name; }
  }
  for (const [name, re] of NON_RESIDENTIAL_ELEMENT) {
    if (re.test(corpus)) signals.push('element:' + name);
  }
  if (WEAK_NON_RESIDENTIAL.test(corpus)) signals.push('weak:non_domestic_wording');
  const residential = RESIDENTIAL_SIGNAL.test(corpus);

  // One stray word is not a building. "cafe" in a schedule of finishes, or a
  // "bar" that turns out to be reinforcement, must not reclassify a house.
  // Two independent signals, or one measured commercial element, is enough.
  const elementHits = signals.filter((s) => s.startsWith('element:')).length;
  const buildingHits = signals.filter((s) => s.startsWith('building:')).length;
  const strong = elementHits >= 1 || buildingHits >= 2;

  if (!signals.length) {
    return { klass: residential ? 'residential' : 'unknown', sector: null, confidence: residential ? 'medium' : 'low', signals: [], residential };
  }
  if (!strong) {
    // A single weak type word. Say so rather than deciding either way — the
    // caller treats 'unknown' as "residential rules still apply".
    return { klass: 'unknown', sector, confidence: 'low', signals, residential };
  }
  return {
    klass: 'non_residential',
    sector,
    confidence: (buildingHits >= 1 && elementHits >= 1) ? 'high' : 'medium',
    signals,
    residential,
  };
}

/**
 * Price a set of locked quantities deterministically.
 * @param {Array} lockedItems - Array of { key, description, unit, qty, override_rate? }
 * @param {string} location - Location string for uplift detection
 * @param {Object} clientRates - Client-specific rates from DB { item_key: value }
 * @param {Object} options - { contingency_pct, ohp_pct, vat_rate, currency, project_type }
 * @returns {Object} - Complete priced BOQ structure
 */
// Coarse dimensional family of a unit, used to catch wrong-key collisions where a
// library rate priced per Nr/item is applied to an m²/m/m³ line (e.g. a built
// cavity wall keyed to `cavity_wall_ties_ss`, which is priced per Nr). Returns
// 'area' | 'vol' | 'len' | 'count' | 'mass' | 'time' | 'item' | '' (unknown).
function unitFamily(u) {
  const x = String(u || '').trim().toLowerCase().replace(/²/g, '2').replace(/³/g, '3').replace(/\./g, '');
  if (x === 'm2') return 'area';
  if (x === 'm3') return 'vol';
  if (x === 'm' || x === 'lm') return 'len';
  if (x === 'nr' || x === 'no' || x === 'each' || x === 'ea') return 'count';
  if (x === 'kg' || x === 't') return 'mass';
  if (x === 'hr' || x === 'day' || x === 'wk' || x === 'week') return 'time';
  if (x === 'item' || x === 'sum' || x === 'ls') return 'item';
  return '';
}

// ───── Unit-based rate ceilings ─────
// Absolute upper bounds per unit type. Catches AI-hallucinated rates and stale
// client_rate_library entries with no matching base rate, regardless of which path
// produced the rate. Values are in GBP; Ireland prices get an additional GBP_TO_EUR
// multiplier before this check runs.
//
// Module scope rather than inside priceLockedQuantities so rateResolver applies the
// identical ceiling. Two copies of these numbers would drift, and the ceiling clip is
// exactly the kind of late rewrite a parallel implementation forgets.
const RATE_CEILINGS_GBP = {
  m:   500,     // any linear-metre item — lead flash and specialist piping cap out around here
  lm:  500,
  'm¹': 500,
  m2:  800,     // any m² item — solid stone cladding max
  'm²': 800,
  sqm: 800,
  m3:  500,    // m³ — reinforced concrete
  'm³': 500,
  kg:  20,
  t:   2500,
  tonne: 2500,
};
// Non-residential ceilings. The domestic table is not a defensible bound on a
// commercial building: curtain walling runs GBP 900-1,400/m2, hygienic wall
// panelling GBP 120-180/m2, structural steel GBP 3,000-4,500/t erected. Clipping
// commercial glazing at the domestic GBP 800/m2 is not a safety net — it is a
// 40% understatement presented as a corrected rate.
const RATE_CEILINGS_COMMERCIAL_GBP = {
  m:   1200,
  lm:  1200,
  'm¹': 1200,
  m2:  1800,   // curtain walling / structural glazing
  'm²': 1800,
  sqm: 1800,
  m3:  900,
  'm³': 900,
  kg:  30,
  t:   5000,
  tonne: 5000,
};

/**
 * Upper bound for a unit. `opts.commercial` switches to the non-residential
 * table; omit it and behaviour is exactly as before.
 */
function ceilingFor(unit, opts) {
  const u = (unit || '').toLowerCase();
  const table = (opts && opts.commercial) ? RATE_CEILINGS_COMMERCIAL_GBP : RATE_CEILINGS_GBP;
  return table[u] || null;  // unknown units (Item, Nr, ea) — no ceiling
}

/**
 * Render the rate library as a compact crib-sheet for an LLM prompt.
 *
 * chat.js used to carry hand-typed copies of this table. They drifted: two copies
 * disagreed with each other AND with this file — excavation 95 vs 75, facing brick
 * 95 vs 82, OSB sarking 18 vs 22, breather membrane 4.50 vs 8, tile battens 9.50 vs
 * 12 — all under a header asserting they were the exact figures to use. Rendering
 * from BASE_RATES makes that class of drift structurally impossible.
 *
 * Keyed by canonical item_key rather than prose, because the key is what the model
 * has to emit; prose names left it guessing at the mapping.
 *
 * Output is sorted and carries no timestamp, so it is byte-identical across calls.
 * That matters: it sits in the cached prompt prefix, and an unstable prefix would
 * silently destroy prompt caching. Locked by a test.
 */
function renderRateCribSheet(opts = {}) {
  const width = opts.width || 110;
  const entries = Object.keys(BASE_RATES).sort().map((key) => {
    const r = BASE_RATES[key];
    // Trim trailing zeros so 5.50 reads 5.5 and 68.00 reads 68 — shorter and stable.
    const rate = String(Math.round(r.rate * 100) / 100);
    return `${key} ${rate}/${r.unit || 'Item'}`;
  });
  const lines = [];
  let line = '';
  for (const e of entries) {
    if (line && (line.length + 3 + e.length) > width) { lines.push(line); line = e; }
    else line = line ? `${line} | ${e}` : e;
  }
  if (line) lines.push(line);
  return lines.join('\n');
}

/**
 * Shadow-mode comparison harness.
 *
 * Phase 1 of the pricing-brain work builds rateResolver as the single ladder every
 * pricing path will eventually call. Before anything trusts it, it has to be shown to
 * reproduce this file's inline ladder on real jobs — not just on the one synthetic eval
 * fixture. So when a resolver is injected, every item is resolved a second time and the
 * two answers are compared.
 *
 * Three properties this must have, in order of importance:
 *
 *   1. It cannot change a price. Nothing here writes to pricedItems, a section subtotal
 *      or a summary figure. It only reads and records.
 *   2. It cannot break a quote. Every call is wrapped; a resolver that throws on every
 *      item degrades to "no shadow data", never to a failed job. Shadow mode is on by
 *      default, so this is load-bearing rather than theoretical.
 *   3. It compares the right thing. Comparison happens per item at the moment the ladder
 *      has finished with that item, BEFORE the job-level caps (section caps, £/m² caps,
 *      the absolute cap). Those caps rescale every line proportionally to hit a job
 *      target and the resolver does not model them, so comparing post-cap rates would
 *      report a mismatch on every capped job and bury the real signal.
 *
 * Dependency injection rather than a require: this file has no imports and no database
 * access, and that purity is why its output is reproducible. The resolver arrives as a
 * function in options.
 */
function createShadowComparer(resolveRate, ctx) {
  const mismatches = [];
  let compared = 0;
  let matched = 0;
  let errors = 0;

  return {
    compare(item, rate, rateSource) {
      compared++;
      try {
        const r = resolveRate({
          itemKey: item.key,
          description: item.description || '',
          unit: item.unit || '',
          qty: item.qty,
          locFactor: ctx.locFactor,
          overrideRate: item.override_rate,
          clientRate: ctx.clientRates ? ctx.clientRates[item.key] : undefined,
          assumedRate: item.assumed_rate,
          region: ctx.region,
          projectType: ctx.projectType,
          nonResidential: ctx.nonResidential === true,
        });
        // Half a penny of tolerance: both sides round to 2dp, so exact float equality
        // would flag rounding noise as a divergence.
        const sameRate = Math.abs(Number(r.rate) - rate) < 0.005;
        const sameSource = r.rateSource === rateSource;
        if (sameRate && sameSource) { matched++; return; }
        mismatches.push({
          key: item.key,
          unit: item.unit || '',
          qty: item.qty,
          pricer_rate: Math.round(rate * 100) / 100,
          resolver_rate: Number(r.rate),
          pricer_source: rateSource,
          resolver_basis: r.basis,
          resolver_source: r.rateSource,
          delta_pct: rate !== 0 ? Math.round(((Number(r.rate) - rate) / rate) * 1000) / 10 : null,
          // Ranks mismatches by money rather than frequency: a 2% divergence on a
          // £40k package matters more than 50% on a £30 line.
          value_at_risk: Math.round(Math.abs(Number(r.rate) - rate) * (Number(item.qty) || 0) * 100) / 100,
        });
      } catch (e) {
        errors++;
        if (errors === 1) console.error('[Pricer] shadow resolver threw:', e.message);
      }
    },
    result() {
      return {
        compared,
        matched,
        errors,
        // Excludes the job-level caps by design — see the note above.
        excludes_job_caps: true,
        mismatches,
      };
    },
  };
}

// Confidence tier per rate_source. The distinction that matters is 'estimated':
// those rates rest on a model guess or on estimateFallbackRate()'s keyword ladder,
// not on anything anyone has ever quoted. That bucket is what the evidence layers
// exist to shrink, so it needs to be visible on every job.
const RATE_SOURCE_TIER = {
  override:           'evidenced',   // a human set this rate for this job
  client_verified:    'evidenced',   // this client's own confirmed rate
  base_library:       'library',     // curated generic rate library (BASE_RATES)
  ai_estimated:       'estimated',   // model-supplied assumed_rate
  fallback_estimated: 'estimated',   // estimateFallbackRate() keyword ladder
  fallback_corrected: 'estimated',   // a guess, then clipped to a unit ceiling
  ceiling_clipped: 'estimated',      // a rate above the unit ceiling, clipped to it
  stated_sum:         'evidenced',   // a provisional/prime-cost sum stated in the documents
};

/**
 * Value-weighted breakdown of where a priced BOQ's rates came from.
 *
 * Weighted by value, not line count, deliberately: one GBP 40k steel package priced
 * off a guess matters far more than twenty GBP 200 lines that weren't. An unrecognised
 * rate_source counts as unknown and is excluded from coverage_pct, so a new source
 * can never inflate the number by accident.
 */
function computeRateSourceCoverage(pricedItems) {
  const byTier = { evidenced: 0, library: 0, estimated: 0, unknown: 0 };
  const bySource = {};
  let total = 0;
  for (const it of (Array.isArray(pricedItems) ? pricedItems : [])) {
    const value = Number(it && it.total) || 0;
    const source = (it && it.rate_source) || 'unknown';
    byTier[RATE_SOURCE_TIER[source] || 'unknown'] += value;
    bySource[source] = (bySource[source] || 0) + value;
    total += value;
  }
  const pct = (v) => (total > 0 ? Math.round((v / total) * 1000) / 10 : 0);
  for (const k of Object.keys(bySource)) bySource[k] = Math.round(bySource[k] * 100) / 100;
  return {
    priced_value: Math.round(total * 100) / 100,
    evidenced_pct: pct(byTier.evidenced),
    library_pct: pct(byTier.library),
    estimated_pct: pct(byTier.estimated),
    unknown_pct: pct(byTier.unknown),
    // Headline: the share of value NOT resting on a guess. This is the figure that
    // must not regress as later phases change how rates are resolved.
    coverage_pct: pct(byTier.evidenced + byTier.library),
    by_source: bySource,
  };
}

function priceLockedQuantities(lockedItems, location, clientRates = {}, options = {}) {
  // Input guard: drop ghost/malformed items before pricing so a stray entry
  // (e.g. one with no key and description "undefined", or a non-numeric qty)
  // can never poison the summed total to NaN / €0. This is a defensive filter,
  // not a change to how legitimate items are priced.
  lockedItems = (Array.isArray(lockedItems) ? lockedItems : []).filter((it) => {
    if (!it || typeof it !== 'object') return false;
    const key = it.key != null && String(it.key).trim();
    const desc = it.description != null && String(it.description).trim();
    if (!key && (!desc || String(it.description).trim().toLowerCase() === 'undefined')) return false;
    return Number.isFinite(parseFloat(it.qty));
  });

  // Strip markup line items the model shouldn't have recorded: contingency,
  // overheads & profit, margin, and prelim-PERCENTAGE allowances. These are
  // added by the summary below (contingency_pct + ohp_pct), so a model-emitted
  // line gets DOUBLE-counted otherwise — the single biggest cause of an Atlas
  // total running ~20%+ above a like-for-like all-in price. Real itemised
  // prelims (scaffold, welfare, skips, supervision) are NOT stripped.
  const _markupRe = /\b(conting\w*|overheads?\s*(&|and)?\s*profit|o\.?h\.?\s*&\s*p|\bohp\b|profit\s+margin|mark-?up|main\s+contractor'?s?\s+(margin|overhead)|design\s+risk\s+allowance)\b/i;
  const _strippedMarkup = [];
  lockedItems = lockedItems.filter((it) => {
    const text = ((it.key || '') + ' ' + (it.description || '')).toLowerCase();
    // Only treat as a markup line when it reads like a percentage allowance,
    // not e.g. "contingency plan" prose — require %, "allowance", or a bare
    // "contingency"/"overheads & profit" heading.
    if (_markupRe.test(text) && /%|allowance|sum\b|provision|overheads|profit|contingenc/i.test(text)) {
      _strippedMarkup.push(it.description || it.key);
      return false;
    }
    return true;
  });

  let locationInfo = detectLocationFactor(location);

  // Region is driven by the property address (Phase: detect-from-drawings).
  // A UK postcode forces GBP + UK VAT even if the account default is EUR; an
  // Irish address forces EUR. Only fall back to options.currency when the
  // address gives no country signal.
  const ukPostcode = /\b[A-Z]{1,2}\d{1,2}[A-Z]?\s*\d[A-Z]{2}\b/i.test(location || '');

  // South Africa. The job's address decides first (a South African place name
  // is decisive); otherwise the account's country (options.country) applies,
  // unless the address is plainly a UK postcode or an explicitly Irish one.
  // The Irish place-name list is substring-based ('clare' is in Clarens, Free
  // State), so for a South African account only an explicit Ireland/Eircode
  // signal moves the job to Ireland.
  //
  // The profile arrives by injection (options.countryPricing, built by
  // lib/countries.pricingOptions) for the same reason the rate resolver does:
  // this file requires nothing. Its `byAddress` flag says the address itself
  // was South African, which beats nothing but a UK postcode.
  const explicitIreland = /ireland|eircode|\bco\.\s*[a-z]/i.test(location || '');
  const cp = options.countryPricing && options.countryPricing.country === 'ZA' ? options.countryPricing : null;
  const za = cp && !ukPostcode && (cp.byAddress || !explicitIreland) ? cp : null;
  if (za) locationInfo = { factor: za.region.factor, label: za.label, isIreland: false, country: 'ZA', region: za.region.name, library: za.libraryRef };

  // An Irish account (options.accountCountry, from lib/countries.pricingOptions)
  // pricing a job whose address gives no country (none yet, or a town neither
  // list knows) prices it as Ireland, not the UK. A caller's explicit currency,
  // a UK postcode or a recognised UK town still decides.
  if (!za && options.accountCountry === 'IE' && !options.currency && !ukPostcode && !locationInfo.isIreland && (locationInfo.label === 'default' || locationInfo.label === 'UK average')) {
    locationInfo = { factor: 1.10, label: 'Ireland (+10%)', isIreland: true };
  }
  const isUKAddress = ukPostcode && !locationInfo.isIreland;
  const isIreland = !za && (locationInfo.isIreland || (!isUKAddress && options.currency === 'EUR'));
  // Front-end parity: rates are all-in competitive prices, so the summary
  // adds NO automatic markup. A builder can still opt back in via their
  // playbook (Pricing Preferences), which arrives here through options.
  const {
    contingency_pct = 0,
    ohp_pct = 0,
  } = options;
  // VAT + currency follow the detected region. A decisive address (UK postcode
  // or Irish location) overrides any account-default passed in options.
  // South African VAT is the statutory 15% whatever UK/Irish default a caller
  // passes in.
  const vat_rate = za ? za.vatRate : (options.vat_rate != null ? options.vat_rate : (isIreland ? 13.5 : 20));
  let currency;
  if (za) currency = 'ZAR';
  else if (isUKAddress) currency = 'GBP';
  else if (locationInfo.isIreland) currency = 'EUR';
  else currency = options.currency || (isIreland ? 'EUR' : 'GBP');
  const CS = za ? za.symbol : (currency === 'EUR' ? '€' : '£');

  // Location factor + currency conversion for Ireland (GBP base rates → EUR)
  let locFactor = locationInfo.factor;
  if (isIreland) {
    locFactor = locationInfo.factor * GBP_TO_EUR; // e.g. 1.10 × 1.17 = 1.287 total uplift
  }
  // South Africa: keys the SA library covers are priced from it directly (x the
  // region factor); anything else is the UK rate x the cost-parity factor x the
  // region factor. The GBP-denominated sanity caps below scale by capScale,
  // which is 1 everywhere else so UK and Irish output is unchanged.
  if (za) locFactor = za.locFactor;
  const capScale = za ? za.capScale : 1;
  // The location-adjusted library rate for a key, in the job's currency.
  const libraryRate = (key) => {
    if (za) { const hit = za.localRate(key); if (hit) return hit.rate; }
    return BASE_RATES[key].rate * locFactor;
  };

  // ───── Merge duplicate items with the same key + unit ─────
  // Without this, the AI can produce 3 separate `window_bespoke_narrow`
  // lines and the pricer faithfully sums them as 3× the cost. Merge first.
  (function dedupeItems() {
    const merged = {};
    const outOrder = [];
    for (const it of lockedItems) {
      if (!it || !it.key) { outOrder.push(it); continue; }
      const unitKey = (it.unit || '').toLowerCase();
      const dedupeKey = it.key + '|' + unitKey;
      if (merged[dedupeKey]) {
        merged[dedupeKey].qty = (merged[dedupeKey].qty || 0) + (it.qty || 0);
        if (it.description && (!merged[dedupeKey].description || it.description.length > merged[dedupeKey].description.length)) {
          merged[dedupeKey].description = it.description;
        }
      } else {
        merged[dedupeKey] = { ...it };
        outOrder.push(dedupeKey);
      }
    }
    const deduped = outOrder.map(k => typeof k === 'string' ? merged[k] : k).filter(Boolean);
    if (deduped.length < lockedItems.length) {
      console.log(`[Pricer] Merged ${lockedItems.length - deduped.length} duplicate key(s)`);
    }
    // mutate in place
    lockedItems.length = 0;
    for (const d of deduped) lockedItems.push(d);
  })();

  const pricedItems = [];
  const warnings = [];
  // Lines whose priced rate is a BOUND rather than a measurement — a human
  // must settle them before the bill is signed.
  const reviewFlags = [];

  // Detect project type to control which auto-corrections apply
  const projectType = options.project_type || detectProjectType(lockedItems);

  // What KIND OF BUILDING is this? Every quantity auto-correction and every
  // cost cap below was calibrated on domestic work, and each one rewrites the
  // bill silently. Outside residential they are not conservative — they are
  // wrong by a factor of three, which is how a 470 m2 sports pavilion left here
  // as a GBP 700,000 bill with all 114 rates rescaled to fit a domestic
  // GBP 2,800/m2 ceiling. `unknown` keeps the historic behaviour; only a
  // positive non-residential finding stands them down.
  const buildingClass = options.building_class && options.building_class.klass
    ? options.building_class
    : detectBuildingClass(lockedItems, `${projectType || ''} ${options.project_title || ''} ${location || ''}`);
  const isNonResidential = buildingClass.klass === 'non_residential';
  // Every cap that rewrote a rate or a quantity, recorded. Nothing here is
  // allowed to happen silently again.
  const capEvents = [];

  // Optional shadow comparison against an injected rate resolver. Absent by default, in
  // which case this function behaves exactly as it did before — no extra work, and no
  // change in output shape beyond an omitted `shadow` key. Declared after projectType so
  // it can carry it as context.
  let shadow = null;
  if (typeof options.resolveRate === 'function' && !za) {
    try {
      shadow = createShadowComparer(options.resolveRate, {
        locFactor, clientRates, region: locationInfo.label, projectType,
        nonResidential: isNonResidential,
      });
    } catch (e) {
      console.error('[Pricer] could not start shadow comparison:', e.message);
    }
  }

  // Cross-validate quantities for all residential project types
  // (extensions, refurbishments, general) — skip only for infrastructure/commercial
  let crossResult = { warnings: [], corrections: [] };
  const skipCrossValidation = projectType === 'infrastructure' || projectType === 'commercial' || isNonResidential;
  if (isNonResidential && !(projectType === 'infrastructure' || projectType === 'commercial')) {
    warnings.push(`Residential quantity auto-corrections were NOT applied: this reads as ${buildingClass.sector || 'non-residential'} work (${buildingClass.signals.slice(0, 4).join(', ')}). Those corrections assume domestic room counts and floor areas.`);
    capEvents.push({ cap: 'residential_quantity_corrections', action: 'suppressed', reason: 'non_residential_building', signals: buildingClass.signals });
  }
  if (!skipCrossValidation) {
    crossResult = crossValidateQuantities(lockedItems, projectType, { floor_area: options.floor_area });
  }
  // Detect duplicate/overlapping items
  const duplicateWarnings = detectDuplicatesAndOverlaps(lockedItems);
  warnings.push(...crossResult.warnings);
  warnings.push(...duplicateWarnings);
  if (_strippedMarkup.length > 0) {
    warnings.push(`Removed ${_strippedMarkup.length} markup line item${_strippedMarkup.length === 1 ? '' : 's'} (${_strippedMarkup.slice(0, 3).join('; ')}${_strippedMarkup.length > 3 ? '…' : ''}) — contingency and overheads & profit are added automatically in the summary, so keeping these would double-count them.`);
  }
  if (crossResult.corrections.length > 0) {
    warnings.push(`⚡ ${crossResult.corrections.length} quantities were auto-corrected before pricing to prevent over-counting.`);
  }

  for (const item of lockedItems) {
    // Rate priority: 1) explicit override in item, 2) client DB rate, 3) base rate library
    let rate, rateSource;
    // True when the rate is a South African library figure. The unit ceilings
    // are GBP bounds on AI / client rates converted at a single parity factor;
    // a curated SA rate (structural steel runs ~16x its UK figure) is not what
    // they guard against, so it is not clipped by them.
    let fromLocalLibrary = false;
    // A sum the tender documents state is not a rate to be derived — it is a
    // figure to be carried. Read it here so it can override whatever the ladder
    // below arrives at, and so it never gets the location factor: a GBP 50,000
    // provisional sum is GBP 50,000 in Cheshire and GBP 50,000 in Chelsea.
    const statedSum = statedSumInDescription(item.description || item.key);
    const carriesStatedSum = statedSum != null && (Number(item.qty) || 1) === 1;
    if (item.override_rate && item.override_rate > 0) {
      rate = item.override_rate;
      rateSource = 'override';
    } else if (clientRates[item.key] && clientRates[item.key] > 0) {
      rate = clientRates[item.key];
      rateSource = 'client_verified';
      // Sanity check: if client rate is wildly different from base rate, prefer base rate
      // This catches corrupted memory engine rates that slipped into clientRates
      if (BASE_RATES[item.key] && BASE_RATES[item.key].rate > 0) {
        const baseWithLoc = libraryRate(item.key);
        const ratio = rate / baseWithLoc;
        if (ratio > 5 || ratio < 0.1) {
          const cs = CS;
          warnings.push(`Client rate for '${item.key}' (${cs}${Math.round(rate * 100) / 100}) is ${ratio.toFixed(1)}x base rate (${cs}${Math.round(baseWithLoc * 100) / 100}) — using base rate instead`);
          rate = baseWithLoc;
          rateSource = 'base_library';
        }
      }
    } else if (BASE_RATES[item.key]) {
      const bk = BASE_RATES[item.key];
      const itemFam = unitFamily(item.unit), keyFam = unitFamily(bk.unit);
      const _desc = String(item.description || '').toLowerCase();
      // Same-unit wrong-key: the whole-system "extend central heating to a new
      // extension" allowance (heating_extension, £4,200/Item) applied to a single
      // radiator move/relocation. Both units say Item, so the family guard below
      // can't see it — price it as a radiator instead.
      const heatingMisuse = item.key === 'heating_extension'
        && /radiator/.test(_desc) && /relocat|reposition|\bmove\b|shift|existing/.test(_desc)
        && !/new\s*extension|throughout|whole|entire/.test(_desc);
      if (itemFam && keyFam && itemFam !== 'item' && keyFam !== 'item' && itemFam !== keyFam) {
        // Wrong-key collision: the library rate is per bk.unit but this line is per
        // item.unit (e.g. a built cavity wall keyed to `cavity_wall_ties_ss`, which
        // is priced per Nr). Don't apply that rate — estimate from the line's unit.
        rate = (item.assumed_rate || estimateFallbackRate(item)) * locFactor;
        rateSource = item.assumed_rate ? 'ai_estimated' : 'fallback_estimated';
        const cs = CS;
        warnings.push(`Key '${item.key}' prices per ${bk.unit} but the line is per ${item.unit} — likely the wrong rate key. Ignored the library rate, used ${rateSource} ${cs}${Math.round(rate * 100) / 100}/${item.unit}.`);
      } else if (heatingMisuse) {
        rate = (item.assumed_rate || estimateFallbackRate(item)) * locFactor;
        rateSource = item.assumed_rate ? 'ai_estimated' : 'fallback_estimated';
        const cs = CS;
        warnings.push(`Key 'heating_extension' (extend whole central heating to a new extension) was applied to a single-radiator move — wrong rate. Re-estimated at ${rateSource} ${cs}${Math.round(rate * 100) / 100}/${item.unit}.`);
      } else {
        rate = libraryRate(item.key);
        rateSource = 'base_library';
        fromLocalLibrary = !!(za && za.localRate(item.key));
      }
    } else {
      // Unknown key — use AI assumed rate, or estimate from unit type
      rate = item.assumed_rate || estimateFallbackRate(item) ;
      rate = rate * locFactor;
      rateSource = item.assumed_rate ? 'ai_estimated' : 'fallback_estimated';
      const currSym = CS;
      warnings.push(`No base rate for '${item.key}' — used ${rateSource} rate ${currSym}${Math.round(rate * 100) / 100}/${item.unit || 'Item'}`);
    }

    // A stated sum overrides anything the ladder derived, and skips the location
    // factor and the ceiling below: it is not our number to adjust.
    if (carriesStatedSum && rateSource !== 'override' && rateSource !== 'client_verified') {
      rate = statedSum;
      rateSource = 'stated_sum';
    }

    // ───── Unit ceiling check — applies to ALL rate paths ─────
    // Catches cases the BASE_RATES vs clientRates ratio check can't, namely
    // when a bad clientRate or AI assumed_rate exists for a key with NO
    // corresponding BASE_RATE (e.g. `extend_private_drain_100mm_wavin` at
    // €3,600/m which is physically impossible for a linear drainage run).
    const unitCeilingGbp = (rateSource === 'stated_sum' || (fromLocalLibrary && rateSource === 'base_library')) ? null : ceilingFor(item.unit, { commercial: isNonResidential });
    if (unitCeilingGbp) {
      const ceilingLocal = unitCeilingGbp * locFactor;  // convert to target currency
      if (rate > ceilingLocal) {
        const cs = CS;
        // CLIP TO THE CEILING — never to estimateFallbackRate(). The fallback is
        // a generic guess unrelated to the ceiling, and swapping it in silently
        // destroyed real bills: garage construction at £17,250/m was replaced
        // with £40.25/m (a 428x cut), a roof strip-out at £2,530/m2 with
        // £74.75/m2, and on one line the "fallback" (£3,680/t) was itself ABOVE
        // the ceiling it was meant to enforce — so the clip did not even hold
        // its own invariant. The ceiling is the highest defensible rate for the
        // unit, so that is what a rate above it becomes.
        const fallback = estimateFallbackRate(item) * locFactor;
        const originalRate = rate;
        const clipped = Math.min(ceilingLocal, Math.max(fallback, ceilingLocal));
        warnings.push(`Rate for '${item.key}' (${cs}${Math.round(rate * 100) / 100}/${item.unit}) exceeds the per-unit ceiling — clipped to ${cs}${Math.round(clipped * 100) / 100}/${item.unit}. Source was ${rateSource}. VERIFY: a rate this far above the ceiling usually means the unit is wrong (a lump sum billed per m/m2), not that the rate is wrong.`);
        rate = clipped;
        rateSource = 'ceiling_clipped';
        // Surface it as a review flag, not just a log line — a clipped rate is
        // an unresolved question about the takeoff, and the number now in the
        // bill is a bound, not a measurement.
        reviewFlags.push({
            key: item.key, unit: item.unit, qty: item.qty,
            originalRate: Math.round(originalRate * 100) / 100,
            ceiling: Math.round(ceilingLocal * 100) / 100,
          reason: 'rate_above_unit_ceiling',
        });
      }
    }

    // Sanity check: if AI assumed_rate looks like a total cost rather than a per-unit rate, cap it
    if (rateSource === 'ai_estimated' && item.qty > 1) {
      const itemTotal = item.qty * rate;
      // If a single line item exceeds £50k with AI-estimated rate, the rate is likely wrong.
      // On non-domestic work a £50k line is ordinary — 45 m² of curtain walling at a
      // perfectly normal £1,240/m² is £56k — and the reference this guard compares
      // against is the DOMESTIC keyword ladder, which answers £45/m² for it. Left
      // as-is the guard turns every commercial facade, M&E and steel package into a
      // domestic rate. Above the domestic band, use the unit ceiling as the reference
      // instead: it is the highest defensible rate for the unit, so a rate above five
      // times THAT really is a total masquerading as a rate.
      const aiCapLineValue = (isNonResidential ? 250000 : 50000) * capScale;
      if (itemTotal > aiCapLineValue && rate > 500 * capScale) {
        const expectedRate = (isNonResidential
          ? (ceilingFor(item.unit, { commercial: true }) || estimateFallbackRate(item))
          : estimateFallbackRate(item)) * locFactor;
        if (rate > expectedRate * 5) {
          const cSym = CS;
          warnings.push(`Rate for '${item.key}' looks too high (${cSym}${Math.round(rate)}/${item.unit || 'Item'} × ${item.qty} = ${cSym}${Math.round(itemTotal).toLocaleString()}). Using fallback rate ${cSym}${Math.round(expectedRate * 100) / 100}/${item.unit || 'Item'} instead.`);
          rate = expectedRate;
          rateSource = 'fallback_corrected';
        }
      }
    }

    const known = BASE_RATES[item.key];
    let baseRate = known || { ...defaultSplitForSection(item.section, item.unit), description: item.description };
    // An SA library rate carries its own labour / materials split.
    const zaHit = za && known ? za.localRate(item.key) : null;
    if (zaHit) baseRate = { ...baseRate, labour: Math.round(zaHit.labourShare * 100) / 100, materials: Math.round((1 - zaHit.labourShare) * 100) / 100 };
    const total = Math.round(item.qty * rate * 100) / 100;
    const labour = Math.round(total * baseRate.labour * 100) / 100;
    const materials = Math.round(total * baseRate.materials * 100) / 100;

    // Build the best possible description:
    // 1) Use AI description if it's detailed (>60 chars) — it likely includes project-specific specs
    // 2) Otherwise prefer BASE_RATES description which has standard specs
    // 3) Fallback to whatever we have
    let bestDescription = item.description || baseRate.description || item.key;
    if (baseRate.description && item.description && item.description.length < 60 && baseRate.description.length > item.description.length) {
      // AI gave a sparse description but we have a richer one in the rate library
      bestDescription = baseRate.description;
    }

    // Flag individual items with suspiciously high totals
    const cs = CS;
    if (total > 25000 * capScale) {
      warnings.push(`High-value item: '${bestDescription}' = ${cs}${Math.round(total).toLocaleString()} (${item.qty} ${item.unit || 'Item'} × ${cs}${Math.round(rate * 100) / 100}) — please verify qty and rate`);
    }

    // The ladder plus both post-ladder guards have finished with this item, so `rate` and
    // `rateSource` are final for it. This is the point the resolver is comparable at —
    // the job-level caps below rescale everything and are not part of the ladder.
    if (shadow) shadow.compare(item, rate, rateSource);

    pricedItems.push({
      key: item.key,
      item_ref: item.item_ref || '',
      description: bestDescription,
      unit: item.unit || baseRate.unit || '',
      qty: item.qty,
      rate: Math.round(rate * 100) / 100,
      labour,
      materials,
      total,
      rate_source: rateSource,
      // South Africa: which SA-RL rate(s) priced this line, or that it had no
      // SA equivalent and was converted from the UK library at parity.
      ...(za && rateSource === 'base_library'
        ? (zaHit ? { library_ref: zaHit.codes.join('+') } : { library_ref: null, converted_from_uk: true })
        : {}),
      qty_source: item.qty_source || 'ai_extracted',
      // One canonical title per element so every bill reads the same way
      // ("1. Substructure & Foundations" and "SUBSTRUCTURE" both print as
      // "Substructure", in the standard slot).
      section: canonicalSectionName(item.section),
      section_raw: item.section || '',
      // The subcontract package this line belongs to — see TRADE_RULES.
      trade: tradeForItem(item),
      working: item.working || '',
    });
  }

  // Group by section
  const sections = {};
  for (const item of pricedItems) {
    if (!sections[item.section]) sections[item.section] = [];
    sections[item.section].push(item);
  }

  const sectionTotals = orderSections(Object.entries(sections).map(([name, items]) => ({
    name,
    items,
    subtotal: items.reduce((s, i) => s + i.total, 0),
  })));

  let constructionTotal = sectionTotals.reduce((s, sec) => s + sec.subtotal, 0);
  // The total as PRICED, before any cap rescales it. Reported alongside the
  // final figure so a capped bill can never present a rescaled total as though
  // it were the priced one — that gap is exactly the "conflicting numbers"
  // the chat and the workbook used to disagree by.
  const preCapConstructionTotal = constructionTotal;

  // ═══════════════════════════════════════════════════════════════════════
  // SECTION-LEVEL COST CAPS — catch over-pricing in individual sections
  // Only for residential extensions (single/two storey)
  // ═══════════════════════════════════════════════════════════════════════
  const ptStr = (options.project_type || projectType || '').toLowerCase();
  // A "pure" extension is one that's NOT combined with a full-house refurb,
  // renovation, conversion, or gut job. A "full house refurb with porch
  // extension" has totally different economics from a single storey extension
  // and must not be capped at single-storey-extension thresholds.
  const isFullHouseProject = /\b(full|whole)\s*(house|home)\b|complete\s+(refurb|renovat)|\bgut\s+(reno|refurb)/i.test(ptStr);
  const isRefurbProject = ptStr.includes('refurb') || ptStr.includes('renovation') || ptStr.includes('renovat');
  const isPureExtension = ptStr.includes('extension') && !isFullHouseProject && !isRefurbProject;
  const isSingleStoreyExt = isPureExtension && (ptStr.includes('single') || (!ptStr.includes('two') && !ptStr.includes('2')));
  const isTwoStoreyExt = isPureExtension && (ptStr.includes('two') || ptStr.includes('2'));
  // Heritage / complex / premium indicators — these projects legitimately run
  // much higher per-m² than a standard extension. Skip the hard caps below so
  // they don't crush the result down to a suspiciously low number.
  const hasPremiumIndicators = /\b(heritage|listed|grade\s*(i|ii|1|2)|premium|high[\s-]?end|bespoke|traditional|period|conservation|cottage|aga\b|liscannor|natural\s+stone)\b/i.test(ptStr);
  // Scale the section caps by actual floor area — the old hardcoded numbers
  // (£12k roof, £16k substructure) assumed a 30-40m² standard extension.
  // For a 90m² extension those caps are ~3× too tight.
  const extFloorArea = options.floor_area || 0;
  const scaleFactor = extFloorArea > 40 ? Math.min(extFloorArea / 40, 3.0) : 1.0;
  if ((isSingleStoreyExt || isTwoStoreyExt) && !hasPremiumIndicators && !isNonResidential) {
    const cs = CS;
    const sectionCaps = {
      'roof':        { max: Math.round((isTwoStoreyExt ? 18000 : 12000) * scaleFactor * capScale), target: Math.round((isTwoStoreyExt ? 14000 :  9000) * scaleFactor * capScale) },
      'electrical':  { max: Math.round((isTwoStoreyExt ? 14000 : 10000) * scaleFactor * capScale), target: Math.round((isTwoStoreyExt ? 11000 :  8000) * scaleFactor * capScale) },
      'substructure':{ max: Math.round((isTwoStoreyExt ? 22000 : 16000) * scaleFactor * capScale), target: Math.round((isTwoStoreyExt ? 18000 : 12000) * scaleFactor * capScale) },
      'mechanical':  { max: Math.round((isTwoStoreyExt ? 10000 :  7000) * scaleFactor * capScale), target: Math.round((isTwoStoreyExt ?  8000 :  5500) * scaleFactor * capScale) },
    };
    for (const sec of sectionTotals) {
      const secLower = sec.name.toLowerCase();
      for (const [capKey, { max, target }] of Object.entries(sectionCaps)) {
        if (secLower.includes(capKey)) {
          if (sec.subtotal > max) {
            const scale = target / sec.subtotal;
            capEvents.push({ cap: 'section_cap', action: 'rescaled', section: sec.name, from: Math.round(sec.subtotal), to: target, scale: Math.round(scale * 10000) / 10000, lines: sec.items.length });
            warnings.push(`Section "${sec.name}" was ${cs}${Math.round(sec.subtotal).toLocaleString()} — exceeds ${cs}${max.toLocaleString()} max for ${isSingleStoreyExt ? 'single' : 'two'} storey extension${scaleFactor > 1 ? ' (scaled for ' + extFloorArea + 'm² floor area)' : ''}. Scaled to ${cs}${target.toLocaleString()}.`);
            for (const item of sec.items) {
              item.rate = Math.round(item.rate * scale * 100) / 100;
              item.total = Math.round(item.qty * item.rate * 100) / 100;
              const labourShare = (item.labour + item.materials > 0) ? item.labour / (item.labour + item.materials) : 0.5;
              item.labour = Math.round(item.total * labourShare * 100) / 100;
              item.materials = Math.round((item.total - item.labour) * 100) / 100;
            }
            sec.subtotal = sec.items.reduce((s, i) => s + i.total, 0);
          }
          break;
        }
      }
    }
    constructionTotal = sectionTotals.reduce((s, sec) => s + sec.subtotal, 0);
  }

  // Post-pricing cost/m² sanity check — estimate floor area from slab items
  // IMPORTANT: For combined projects (extension + loft + refurb), slab area is only
  // the extension footprint — NOT the total project scope. Use options.floor_area if available
  const slabItems = pricedItems.filter(i => i.key === 'concrete_slab_150mm' || i.key === 'concrete_slab_100mm');
  const slabArea = slabItems.reduce((s, i) => s + i.qty, 0);
  // Where the floor area came from matters more than the number. A slab line is
  // the footprint of NEW ground-bearing slab, not the building's GIA — on the
  // pavilion the two differed by 220 m2 and the cap divided by the wrong one.
  // Only an area the caller actually supplied is trusted for a cap that rewrites
  // every rate in the bill.
  const floorAreaSource = options.floor_area ? 'supplied' : (slabArea > 0 ? 'slab_proxy' : 'none');
  const estimatedFloorArea = options.floor_area || slabArea;
  if (estimatedFloorArea > 0) {
    const costPerM2 = constructionTotal / estimatedFloorArea;
    const pTypeStr = (options.project_type || projectType || '').toLowerCase();
    const capIsNewBuild = projectType === 'new_build' || pTypeStr.includes('new build') || pTypeStr.includes('new dwelling');
    const capIsHMO = pTypeStr.includes('hmo');
    const capIsInfra = projectType === 'infrastructure' || pTypeStr.includes('infrastructure');
    // Full-house / whole-house refurb has much higher £/m² envelope than a simple
    // extension — premium finishes can legitimately hit £4-5k/m² without being wrong.
    const capIsFullHouseRefurb = /\b(full|whole)\s*(house|home)\b|complete\s+(refurb|renovat)|\bgut\s+(reno|refurb)/i.test(pTypeStr);
    // Combined residential projects (extension+loft, extension+refurb) still need cost caps
    // — just with slightly higher thresholds than a simple single-trade extension
    const capIsCombinedResidential = !capIsFullHouseRefurb
      && (pTypeStr.includes('loft') || pTypeStr.includes('refurb') || pTypeStr.includes('conversion'))
      && (projectType === 'residential_extension' || pTypeStr.includes('extension'));
    const capIsResidential = (projectType === 'residential_extension' || projectType === 'general' || capIsCombinedResidential)
      && !capIsHMO && !capIsInfra && !isNonResidential;
    if (isNonResidential) {
      capEvents.push({ cap: 'cost_per_m2', action: 'suppressed', reason: 'non_residential_building', sector: buildingClass.sector, signals: buildingClass.signals });
      warnings.push(`Residential cost/m2 cap NOT applied: this reads as ${buildingClass.sector || 'non-residential'} work. The GBP 2,000-3,500/m2 envelope is a house envelope; applying it here would rescale every rate in the bill to fit a building type this is not.`);
    }

    let maxCostPerM2, targetCostPerM2, typicalRange, projectLabel;
    if (capIsNewBuild) {
      maxCostPerM2 = 3000; targetCostPerM2 = 2200; typicalRange = '€1,800-3,000'; projectLabel = 'new builds';
    } else if (capIsFullHouseRefurb) {
      // Full/whole house refurbishment — premium spec can legitimately hit £4-5k/m²
      maxCostPerM2 = 6000; targetCostPerM2 = 4000; typicalRange = '£2,000-6,000'; projectLabel = 'full house refurbishments';
    } else if (capIsCombinedResidential) {
      // Extension + loft/conversion: higher complexity but still residential — cap at £4,000/m²
      maxCostPerM2 = 4000; targetCostPerM2 = 3000; typicalRange = '£2,500-4,000'; projectLabel = 'extension + loft/conversion projects';
    } else if (capIsHMO || capIsInfra || isNonResidential) {
      // No domestic envelope exists for these. The final `else` below used to
      // catch them and hand back the GBP 3,500/m2 extension figure whatever the
      // building was — the bucket logic said "not residential" and the number it
      // returned was the residential one anyway. That is the branch the pavilion
      // fell down.
      maxCostPerM2 = 999999; targetCostPerM2 = 999999; typicalRange = 'variable'; projectLabel = 'non-domestic / HMO / infrastructure';
    } else {
      // Simple residential extensions
      maxCostPerM2 = 3500; targetCostPerM2 = 2800; typicalRange = '£2,000-3,500'; projectLabel = 'extensions';
    }

    // Envelopes are GBP; convert to the job's currency (x1 outside South Africa).
    if (capScale !== 1 && maxCostPerM2 < 999999) {
      maxCostPerM2 = Math.round(maxCostPerM2 * capScale);
      targetCostPerM2 = Math.round(targetCostPerM2 * capScale);
      typicalRange = `${CS}${maxCostPerM2.toLocaleString()} max`;
    }

    // A cap that rewrites every rate in the bill may only run on a floor area
    // somebody actually gave us. The slab line is a proxy, and on the pavilion
    // it was the wrong one by 220 m2 — GIA 470, slab 250, cap 250 x 2,800 =
    // GBP 700,000, and 114 rates were multiplied by 0.3198 to reach it. On a
    // proxy area the breach is reported and left for a human to settle.
    if (costPerM2 > maxCostPerM2 && maxCostPerM2 < 999999 && floorAreaSource === 'slab_proxy') {
      const cs = CS;
      warnings.push(`COST CHECK (not applied): construction is ${cs}${Math.round(costPerM2).toLocaleString()}/m2 against a ${cs}${maxCostPerM2}/m2 envelope for ${projectLabel}, but the ${estimatedFloorArea.toFixed(0)} m2 floor area is inferred from the slab line, not measured. No rates were changed. Confirm the gross internal floor area — if the bill really is over the envelope the quantities need review, not a rescale.`);
      capEvents.push({ cap: 'cost_per_m2', action: 'reported_only', reason: 'floor_area_is_slab_proxy', cost_per_m2: Math.round(costPerM2), envelope: maxCostPerM2, floor_area: estimatedFloorArea });
      reviewFlags.push({ reason: 'cost_per_m2_over_envelope_unverified_area', cost_per_m2: Math.round(costPerM2), envelope: maxCostPerM2, floor_area: estimatedFloorArea, floor_area_source: 'slab_proxy' });
    } else if (costPerM2 > maxCostPerM2 && maxCostPerM2 < 999999) {
      const scaleFactor = (targetCostPerM2 * estimatedFloorArea) / constructionTotal;
      const cs = CS;
      capEvents.push({ cap: 'cost_per_m2', action: 'rescaled', from: Math.round(constructionTotal), to: Math.round(targetCostPerM2 * estimatedFloorArea), scale: Math.round(scaleFactor * 10000) / 10000, lines: pricedItems.length, floor_area: estimatedFloorArea, floor_area_source: floorAreaSource });
      reviewFlags.push({ reason: 'every_rate_rescaled_by_cost_cap', scale: Math.round(scaleFactor * 10000) / 10000, lines: pricedItems.length });
      warnings.push(`COST CAP APPLIED: Construction was ${cs}${Math.round(costPerM2).toLocaleString()}/m² (${estimatedFloorArea.toFixed(1)}m² floor area), exceeds ${cs}${maxCostPerM2}/m² cap. Typical ${projectLabel} cost ${typicalRange}/m². All items scaled by ${(scaleFactor * 100).toFixed(0)}% to bring to ~${cs}${targetCostPerM2}/m².`);

      // Scale down every item total proportionally
      for (const item of pricedItems) {
        const labourShare = (item.labour + item.materials > 0) ? item.labour / (item.labour + item.materials) : 0.5;
        item.rate = Math.round(item.rate * scaleFactor * 100) / 100;
        item.total = Math.round(item.qty * item.rate * 100) / 100;
        item.labour = Math.round(item.total * labourShare * 100) / 100;
        item.materials = Math.round((item.total - item.labour) * 100) / 100;
      }

      // Recalculate construction total after scaling
      constructionTotal = sectionTotals.reduce((s, sec) => {
        sec.subtotal = sec.items.reduce((ss, i) => ss + i.total, 0);
        return s + sec.subtotal;
      }, 0);
    } else if (costPerM2 > maxCostPerM2) {
      const cs = CS;
      warnings.push(`Cost/m² note: Construction is ${cs}${Math.round(costPerM2).toLocaleString()}/m² (${estimatedFloorArea.toFixed(1)}m²). No cap applied — HMO/infrastructure project types have variable costs.`);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // ABSOLUTE CONSTRUCTION TOTAL CAP — last-resort safety net for extensions.
  // Scales with floor area instead of a hardcoded number — the old £80k /
  // £130k absolute caps assumed a 30-40m² extension and crushed large or
  // premium extensions (e.g. 90m² Irish cottage extension legitimately at
  // €1,500/m² got nuked to €687/m²).
  //
  // Skipped entirely when the project has premium / heritage indicators —
  // those legitimately exceed normal extension economics.
  // ═══════════════════════════════════════════════════════════════════════
  if (!hasPremiumIndicators && (isSingleStoreyExt || isTwoStoreyExt) && extFloorArea > 0 && !isNonResidential) {
    // Max £/m² for extension construction before we consider the pricer to
    // have gone off the rails. Cost/m² cap above already handles the softer
    // typical-range check; this is the hard ceiling.
    const maxPerM2 = Math.round((isTwoStoreyExt ? 4200 : 4000) * capScale);
    const targetPerM2 = Math.round((isTwoStoreyExt ? 3200 : 3000) * capScale);
    const absoluteMax = maxPerM2 * extFloorArea;
    const absoluteTarget = targetPerM2 * extFloorArea;
    if (constructionTotal > absoluteMax) {
      const scale = absoluteTarget / constructionTotal;
      const cs = CS;
      capEvents.push({ cap: 'absolute_total', action: 'rescaled', from: Math.round(constructionTotal), to: Math.round(absoluteTarget), scale: Math.round(scale * 10000) / 10000, lines: pricedItems.length, floor_area: extFloorArea });
      reviewFlags.push({ reason: 'every_rate_rescaled_by_total_cap', scale: Math.round(scale * 10000) / 10000, lines: pricedItems.length });
      warnings.push(`TOTAL CAP: ${isSingleStoreyExt ? 'Single' : 'Two'} storey extension construction was ${cs}${Math.round(constructionTotal).toLocaleString()} (${cs}${Math.round(constructionTotal / extFloorArea)}/m² over ${extFloorArea}m²) — exceeds ${cs}${maxPerM2}/m² ceiling. Scaled to ~${cs}${Math.round(absoluteTarget).toLocaleString()}.`);
      for (const item of pricedItems) {
        item.rate = Math.round(item.rate * scale * 100) / 100;
        item.total = Math.round(item.qty * item.rate * 100) / 100;
        const ls = (item.labour + item.materials > 0) ? item.labour / (item.labour + item.materials) : 0.5;
        item.labour = Math.round(item.total * ls * 100) / 100;
        item.materials = Math.round((item.total - item.labour) * 100) / 100;
      }
      for (const sec of sectionTotals) { sec.subtotal = sec.items.reduce((s, i) => s + i.total, 0); }
      constructionTotal = sectionTotals.reduce((s, sec) => s + sec.subtotal, 0);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // MARKUP BY TRADE
  // ohp_pct is the default markup on every line. options.trade_markup
  // ({ 'Electrical': 10, 'Carpentry & Joinery': 20, … }) overrides it for the
  // lines in that trade package — a builder cannot get away with much on the
  // electrician and plumber but needs more on their own labour and materials.
  // With no per-trade entries this is exactly constructionTotal × ohp_pct.
  // Contingency stays on the construction total; VAT on the lot, as before.
  // ═══════════════════════════════════════════════════════════════════════
  const tradeMarkup = normaliseTradeMarkup(options.trade_markup);
  const markupByTrade = Object.keys(tradeMarkup).length > 0;
  const markupPctFor = (trade) => (Object.prototype.hasOwnProperty.call(tradeMarkup, trade) ? tradeMarkup[trade] : ohp_pct);
  let ohpExact = 0;
  for (const item of pricedItems) {
    item.markup_pct = markupPctFor(item.trade);
    const m = item.total * (item.markup_pct / 100);
    item.markup = Math.round(m * 100) / 100;
    item.total_with_markup = Math.round((item.total + m) * 100) / 100;
    ohpExact += m;
  }
  for (const sec of sectionTotals) {
    const m = sec.items.reduce((s, i) => s + i.total * (i.markup_pct / 100), 0);
    sec.markup = Math.round(m * 100) / 100;
    sec.total_with_markup = Math.round((sec.subtotal + m) * 100) / 100;
    sec.markup_pct = sec.subtotal > 0 ? Math.round((m / sec.subtotal) * 10000) / 100 : ohp_pct;
    // Which trade packages this element draws on, most valuable first.
    const byTrade = {};
    for (const i of sec.items) byTrade[i.trade] = (byTrade[i.trade] || 0) + i.total;
    sec.trades = Object.entries(byTrade).sort((a, b) => b[1] - a[1]).map(([t]) => t);
  }
  // Trade packages — the subcontractor view of the same lines.
  const tradeAcc = {};
  for (const item of pricedItems) {
    const t = tradeAcc[item.trade] || (tradeAcc[item.trade] = { trade: item.trade, item_count: 0, labour: 0, materials: 0, subtotal: 0, markup: 0, sections: {} });
    t.item_count += 1;
    t.labour += item.labour;
    t.materials += item.materials;
    t.subtotal += item.total;
    t.markup += item.total * (item.markup_pct / 100);
    t.sections[item.section] = (t.sections[item.section] || 0) + item.total;
  }
  const trades = Object.values(tradeAcc)
    .sort((a, b) => ((TRADE_RANK[a.trade] ?? 999) - (TRADE_RANK[b.trade] ?? 999)))
    .map((t) => ({
      trade: t.trade,
      item_count: t.item_count,
      labour: Math.round(t.labour * 100) / 100,
      materials: Math.round(t.materials * 100) / 100,
      subtotal: Math.round(t.subtotal * 100) / 100,
      markup_pct: markupPctFor(t.trade),
      markup_overridden: Object.prototype.hasOwnProperty.call(tradeMarkup, t.trade),
      markup: Math.round(t.markup * 100) / 100,
      total_with_markup: Math.round((t.subtotal + t.markup) * 100) / 100,
      share_pct: constructionTotal > 0 ? Math.round((t.subtotal / constructionTotal) * 1000) / 10 : 0,
      sections: Object.entries(t.sections).sort((a, b) => b[1] - a[1]).map(([s]) => s),
    }));

  const contingency = Math.round(constructionTotal * (contingency_pct / 100) * 100) / 100;
  const netTotal = constructionTotal + contingency;
  const ohp = Math.round(ohpExact * 100) / 100;
  const netWithOhp = netTotal + ohp;
  const vat = Math.round(netWithOhp * (vat_rate / 100) * 100) / 100;
  const grandTotal = netWithOhp + vat;

  const result = {
    sections: sectionTotals,
    summary: {
      construction_total: Math.round(constructionTotal * 100) / 100,
      // What the bill came to before any cap touched it. Equal to
      // construction_total whenever nothing was rescaled.
      pre_cap_construction_total: Math.round(preCapConstructionTotal * 100) / 100,
      rates_rescaled_by_cap: capEvents.some((e) => e.action === 'rescaled'),
      contingency_pct,
      contingency: Math.round(contingency * 100) / 100,
      net_total: Math.round(netTotal * 100) / 100,
      ohp_pct,
      ohp: Math.round(ohp * 100) / 100,
      // Markup by trade: the per-trade map that was applied, whether any
      // trade differs from the default, and the blended rate the OH&P figure
      // works out at across the whole bill.
      markup_by_trade: markupByTrade,
      trade_markup: tradeMarkup,
      ohp_effective_pct: constructionTotal > 0 ? Math.round((ohp / constructionTotal) * 10000) / 100 : ohp_pct,
      construction_total_with_markup: Math.round((constructionTotal + ohp) * 100) / 100,
      trades,
      net_with_ohp: Math.round(netWithOhp * 100) / 100,
      vat_rate,
      vat: Math.round(vat * 100) / 100,
      grand_total: Math.round(grandTotal * 100) / 100,
      currency,
      country: za ? 'ZA' : (currency === 'EUR' ? 'IE' : 'GB'),
      // Computed after the cap rescaling above, so it describes the numbers actually
      // being delivered rather than the pre-cap ones.
      rate_source_coverage: computeRateSourceCoverage(pricedItems),
    },
    location: locationInfo,
    project_type: projectType,
    building_class: buildingClass,
    warnings,
    review_flags: reviewFlags,
    // Every cap that rewrote a rate or a quantity, and every cap that stood
    // itself down. A rescale is never allowed to be invisible again.
    cap_events: capEvents,
    corrections: crossResult.corrections,
    item_count: pricedItems.length,
    priced_at: new Date().toISOString(),
  };

  // Attached only when a resolver was injected, so the default result shape is unchanged
  // and every existing consumer sees exactly what it saw before.
  if (shadow) result.shadow = shadow.result();

  return result;
}

/**
 * Convert priced result to the sections[] format expected by boqGenerator
 */
function toPricedSections(pricedResult) {
  let itemCounter = 1;
  return pricedResult.sections.map((sec, si) => ({
    number: String(si + 1),
    title: sec.name,
    markup: sec.markup,
    markup_pct: sec.markup_pct,
    total_with_markup: sec.total_with_markup,
    trades: sec.trades,
    items: sec.items.map((item, ii) => {
      // Format working field to match professional BOQ style
      let formattedWorking = '';
      if (item.working) {
        // If working already starts with "(As specified:" or "(Calculated:", use as-is
        const w = item.working.trim();
        if (w.startsWith('(')) {
          formattedWorking = `\n  ${w}`;
        } else if (w.toLowerCase().startsWith('as specified')) {
          formattedWorking = `\n  (${w})`;
        } else {
          formattedWorking = `\n  (${w})`;
        }
      }
      return {
      item: `${si + 1}.${ii + 1}`,
      description: item.description + formattedWorking,
      unit: item.unit,
      qty: item.qty,
      rate: item.rate,
      labour: item.labour,
      materials: item.materials,
      total: item.total,
      rate_source: item.rate_source,
      library_ref: item.library_ref || null,
      converted_from_uk: !!item.converted_from_uk,
      trade: item.trade,
      markup_pct: item.markup_pct,
    };
    }),
  }));
}

function getBaseRate(key) {
  return BASE_RATES[key] || null;
}

module.exports = { priceLockedQuantities, toPricedSections, detectLocationFactor, getBaseRate, BASE_RATES, LOCATION_FACTORS, unitFamily, detectDuplicatesAndOverlaps, computeRateSourceCoverage, RATE_SOURCE_TIER, renderRateCribSheet, detectBuildingClass, RATE_CEILINGS_COMMERCIAL_GBP, statedSumInDescription,
  estimateFallbackRate, ceilingFor, RATE_CEILINGS_GBP, GBP_TO_EUR,
  // Trade packages + canonical sections (pure, deterministic)
  TRADES, tradeForItem, normaliseTradeMarkup, CANONICAL_SECTION_NAMES, canonicalSectionName, cleanSectionTitle, orderSections };
