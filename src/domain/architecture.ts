// Advisory prompts only. No object placement, code determination or approval.
export const disciplines = ['Plumbing','Mechanical','Electrical','Sprinkler'] as const;
type Tasks = readonly [string,string,string,string];
const common: Tasks = [
  'Establish fixture demand, drainage destinations, vents and stack continuity',
  'Confirm use, ventilation loads, outside air and exhaust paths',
  'Confirm loads, distribution, lighting and emergency supply',
  'Confirm hazard classification, water supply, obstructions and coverage'
];
const rules: [string,RegExp,Tasks][] = [
  ['Parking',/\b(PARKING|GARAGE|CAR PARK|PARKING GARAGE)\b/,[
    'Review area and trench drains, grading, storm disposal and cleanouts',
    'Evaluate garage exhaust, make-up air and controls',
    'Evaluate vehicle charging, garage lighting and exhaust power',
    'Check garage hazards, beam obstructions and freeze exposure']],
  ['Refuse',/\b(REFUSE|TRASH|GARBAGE|COMPACTOR|RECYCLING)\b/,[
    'Check floor drain, trap seal, washdown and sanitary tie-in',
    'Check dedicated exhaust and pressure separation',
    'Check compactor supply, disconnect and lighting',
    'Review waste storage, chute and enclosure protection']],
  ['Wet area',/\b(WC|TOILET|BATH(?:ROOM)?|LAVATORY|RESTROOM|SHOWER|LAUNDRY|WASHER)\b/,[
    'Locate fixtures and verify water, traps, vents and waste paths',
    'Check exhaust discharge and make-up air',
    'Review wet-area protection and appliance circuits',
    'Review partitions, coverage and any proposed omissions']],
  ['Kitchen',/\b(KITCHEN(?:ETTE)?|PANTRY|DISHWASHER)\b/,[
    'Check sink, dishwasher, waste, vent and hot water demand',
    'Confirm cooking equipment, hood and replacement air',
    'Review appliance loads and counter circuits',
    'Check cooking hazards and hood coordination']],
  ['Circulation',/\b(STAIR(?:S|WELL)?|LOBBY|HALLWAY|CORRIDOR|FOYER|ELEVATOR|ELEV)\b/,[
    'Review pit drainage, riser access and cleanout locations',
    'Review smoke control and shaft pressure boundaries',
    'Review exit signs, egress lighting and elevator power',
    'Review landing, shaft and lobby protection']],
  ['Occupied area',/\b(BEDROOM|LIVING|OFFICE|GYM|LOUNGE|RETAIL|RECREATION|COMMERCIAL|AMENITY)\b/,[
    'Check occupant demand and fixture access',
    'Determine occupancy, heating, cooling and ventilation inputs',
    'Review receptacles, lighting and connected loads',
    'Check occupancy hazard and partition coverage']],
  ['Water detention',/\bDETENTION TANK\b/,[
    'Confirm storm storage, controlled discharge, overflow and maintenance access',
    'Review enclosure ventilation and access',
    'Check monitoring, pump loads and controls if applicable',
    'Review access and separation from fire water storage']],
  ['Storage',/\b(STORAGE|MAIL ROOM)\b/,[
    'Check drainage exposure and overhead piping restrictions',
    'Check ventilation and stored materials',
    'Review lighting and any charging equipment',
    'Identify commodities and storage heights']],
  ['Exterior space',/\b(BALCONY|TERRACE)\b/,[
    'Review drainage, overflow and discharge below',
    'Check intake and exhaust clearances',
    'Check exterior lighting and weather exposure',
    'Check projections, construction and coverage']],
  ['Roof',/\bROOF\b/,[
    'Identify catchments, primary and overflow drains and storm leaders',
    'Check air intake and discharge separation',
    'Review rooftop equipment power and service access',
    'Check rooftop enclosures and freeze risk']],
  ['Service space',/\b(SHAFT|MECH(?:ANICAL)?|ELECTRICAL|MEP|HWH|IT CL|BOILER|UTILITY|CELLAR)\b/,[
    'Review equipment drains, risers, valves and service clearances',
    'Check equipment access, combustion air and penetrations',
    'Check distribution, clearances and equipment feeds',
    'Review equipment hazards, penetrations and riser access']]
];
export type Sheet = {id:string;number:string;floor:string;layout:string;sha:string;page:number};
export function architectural(number:string|null,name:string,sha:string|null,purpose:string){
  return !!sha && /^[a-f0-9]{64}$/i.test(sha) && /^A-?\d{2,4}(?:\.\d+)?$/i.test(number?.trim()??'')
    && purpose==='floor_plan' && /\.dwg$/i.test(name)
    && /(?:\bARCH(?:ITECTURAL)?\b|\bA-?\d{2,4}\b)/i.test(name)
    && !/\b(?:PLUMBING|MECHANICAL|ELECTRICAL|SPRINKLER|MEP|[MPES]-?\d{2,4})\b/i.test(name);
}
export type Label = {layout:string;handle:string;reason:string;point:{x:number;y:number}};
export function assess(sheet:Sheet,labels:Label[]){
  const areas=rules.map(([name,pattern,tasks])=>{
    const evidence=labels.filter(l=>l.layout===sheet.layout && pattern.test(l.reason.toUpperCase().replace(/[_-]/g,' ')));
    return {name,tasks,evidence};
  }).filter(a=>a.evidence.length);
  const matched=new Set(areas.flatMap(a=>a.evidence));
  return {sheet,areas,common,disciplines,hold:true as const,
    unmatched:labels.filter(l=>l.layout===sheet.layout&&!matched.has(l)).length};
}
export type Assessment=ReturnType<typeof assess>;
