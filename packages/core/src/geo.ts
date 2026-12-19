import type { Zone } from './types';

/**
 * DUSIB publishes shelter names but no coordinates. This gazetteer maps locality names found in
 * those names to approximate locality centres (spec I2: "labelled approximate"). Entries are
 * matched in order, so more specific phrases come first. Unmatched names fall back to the city
 * centre with geoPrecision 'city' and are left off the map.
 */
type Entry = [keywords: string[], lat: number, lon: number, label: string];

const GAZETTEER: Entry[] = [
  // Specific phrases first (they contain words that also match broader entries).
  [['sabzi mandi tilak nagar', 'tilak nagar'], 28.6390, 77.0960, 'Tilak Nagar'],
  [['ram lila ground nand nagri', 'nand nagri', 'nand nagari'], 28.6950, 77.3050, 'Nand Nagri'],
  [['jalebi chowk sultanpur', 'sultanpuri'], 28.7040, 77.0750, 'Sultanpuri'],
  [['district centre, behind hilton', 'chilla goan dist centre'], 28.6290, 77.0780, 'Janakpuri District Centre'],
  [['noida link road', 'delhi police apartment'], 28.6010, 77.2860, 'Noida Link Road'],
  [['new delhi railway station'], 28.6430, 77.2190, 'New Delhi Railway Station'],
  [['old yamuna bridge', 'iron brigde', 'iron bridge', 'yamuna bazar old bridge'], 28.6615, 77.2425, 'Old Yamuna Bridge'],
  [['geeta ghat'], 28.6640, 77.2385, 'Geeta Ghat'],
  [['kalkaji mandir'], 28.5500, 77.2590, 'Kalkaji Mandir'],
  [['chacha nehru hospital'], 28.6560, 77.2700, 'Chacha Nehru Hospital'],
  [['lal bahadur shastri hospital', 'khichrip'], 28.6260, 77.3020, 'Khichripur'],
  [['gb pant'], 28.6390, 77.2370, 'GB Pant Hospital'],
  [['rml hospital'], 28.6260, 77.2000, 'RML Hospital'],
  [['lady hardinge'], 28.6340, 77.2090, 'Lady Hardinge Hospital'],
  [['safdarjung hospital', 'sports injury', 'subway at aiims', 'aiims safdarjung'], 28.5680, 77.2070, 'Safdarjung Hospital'],
  [['safdarjung near safdarjang airport'], 28.5840, 77.2050, 'Safdarjung Airport'],
  [['aiims', 'yusuf sarai'], 28.5672, 77.2100, 'AIIMS'],
  [['gtb', 'ihbas'], 28.6860, 77.3100, 'GTB Hospital'],
  [['lnjp'], 28.6380, 77.2380, 'LNJP Hospital'],
  // Old Delhi and central
  [['fatehpuri'], 28.6566, 77.2219, 'Fatehpuri'],
  [['lahori gate'], 28.6573, 77.2196, 'Lahori Gate'],
  [['jama masjid', 'meena bazar'], 28.6507, 77.2334, 'Jama Masjid'],
  [['turkman gate'], 28.6428, 77.2347, 'Turkman Gate'],
  [['asaf ali', 'asif ali', 'haj manzil'], 28.6420, 77.2370, 'Asaf Ali Road'],
  [['delhi gate'], 28.6406, 77.2405, 'Delhi Gate'],
  [['ram lila ground', 'himmat garh', 'ramleela', 'ram leela'], 28.6400, 77.2300, 'Ramlila Maidan'],
  [['kundewalan'], 28.6490, 77.2250, 'Ajmeri Gate'],
  [['parda bagh'], 28.6460, 77.2410, 'Daryaganj'],
  [['yamuna bazar', 'yamuna bajar', 'hanuman mandir', 'priyadarshnay colony', 'old hanuman mandir'], 28.6610, 77.2390, 'Yamuna Bazar'],
  [['mori gate', 'khoa mandi', 'phool mandi'], 28.6655, 77.2250, 'Mori Gate'],
  [['kashmere gate', 'chabi ganj'], 28.6670, 77.2290, 'Kashmere Gate'],
  [['roshanara', 'katra maula'], 28.6700, 77.2040, 'Roshanara Road'],
  [['kabir basti', 'malka ganj', 'subzi mandi police'], 28.6740, 77.2020, 'Malka Ganj'],
  [['s.p. mukharjee'], 28.6600, 77.2250, 'SP Mukherjee Marg'],
  [['sarai phoosh'], 28.6630, 77.2160, 'Sarai Phoos'],
  [['pahar ganj', 'paharganj', 'multani'], 28.6450, 77.2130, 'Paharganj'],
  [['chamelian', 'idgah'], 28.6560, 77.2080, 'Sadar Bazar'],
  [['motia khan', 'nabi karim'], 28.6500, 77.2080, 'Motia Khan'],
  [['jhandewalan'], 28.6440, 77.2000, 'Jhandewalan'],
  [['karol bagh', 'regharpura', 'bapa nagar', 'tank road'], 28.6519, 77.1909, 'Karol Bagh'],
  [['padam nagar'], 28.6690, 77.1950, 'Kishanganj'],
  [['bangla sahib', 'raza bazar'], 28.6264, 77.2090, 'Bangla Sahib'],
  [['mandir marg'], 28.6330, 77.2000, 'Mandir Marg'],
  [['lodhi road', 'sai baba', 'indian social institute'], 28.5900, 77.2270, 'Lodhi Road'],
  [['khan market'], 28.6000, 77.2270, 'Khan Market'],
  [['kaka nagar'], 28.6000, 77.2310, 'Kaka Nagar'],
  [['nizamuddin'], 28.5900, 77.2450, 'Nizamuddin'],
  [['sarai kale khan', 'dangal maidan'], 28.5890, 77.2560, 'Sarai Kale Khan'],
  [['kidwai nagar'], 28.5740, 77.2100, 'Kidwai Nagar'],
  [['laxmi bai nagar'], 28.5780, 77.2050, 'Laxmibai Nagar'],
  [['moti bagh'], 28.5790, 77.1720, 'Moti Bagh'],
  [['bapu dham'], 28.5870, 77.1880, 'Bapu Dham'],
  [['kotla mubarakpur', 'kotla mubrakpur'], 28.5760, 77.2250, 'Kotla Mubarakpur'],
  // South
  [['green park'], 28.5590, 77.2070, 'Green Park'],
  [['arjun nagar'], 28.5650, 77.2100, 'Arjun Nagar'],
  [['gautam nagar'], 28.5640, 77.2140, 'Gautam Nagar'],
  [['humayunpur'], 28.5600, 77.2010, 'Humayunpur'],
  [['munirka', 'r. k. pur', 'r.k. pur', 'r.k.pur', 'hayaat', 'hayat', 'bikaji'], 28.5600, 77.1800, 'RK Puram'],
  [['vasant vihar', 'auxilium'], 28.5600, 77.1600, 'Vasant Vihar'],
  [['iit flyover'], 28.5500, 77.2000, 'IIT Flyover'],
  [['kilokari'], 28.5730, 77.2580, 'Kilokri'],
  [['sunlight colony'], 28.5730, 77.2530, 'Sunlight Colony'],
  [['siriniwaspuri', 'srinivaspuri', 'leprosy colony'], 28.5650, 77.2550, 'Srinivaspuri'],
  [['nehru place'], 28.5491, 77.2533, 'Nehru Place'],
  [['kalkaji'], 28.5490, 77.2590, 'Kalkaji'],
  [['taimur nagar'], 28.5660, 77.2690, 'Taimur Nagar'],
  [['okhla', 'modi mill', 'modi flour', 'modi floor'], 28.5550, 77.2750, 'Okhla'],
  [['jasola'], 28.5390, 77.2860, 'Jasola'],
  [['dakshinpuri'], 28.5150, 77.2390, 'Dakshinpuri'],
  [['chattarpur', 'chatterpur', 'chhatarpur'], 28.5000, 77.1840, 'Chhatarpur'],
  [['badarpur'], 28.4940, 77.3030, 'Badarpur'],
  // East
  [['akshardham'], 28.6127, 77.2773, 'Akshardham'],
  [['mayur vihar', 'dnd', 'holiday inn', 'nangli', 'chilla'], 28.6040, 77.2950, 'Mayur Vihar'],
  [['pandav nagar'], 28.6150, 77.2760, 'Pandav Nagar'],
  [['laxmi nagar', 'shakarpur', 'ganesh nagar'], 28.6304, 77.2773, 'Laxmi Nagar'],
  [['lalita park'], 28.6340, 77.2770, 'Lalita Park'],
  [['geeta colony', 'shamsan ghat', 'shamshan ghat'], 28.6540, 77.2690, 'Geeta Colony'],
  [['trilokpuri', 'kalyanvas', 'chand cinema'], 28.6080, 77.3080, 'Trilokpuri'],
  [['ghazipur'], 28.6250, 77.3250, 'Ghazipur'],
  [['anand vihar'], 28.6469, 77.3159, 'Anand Vihar'],
  [['vishwas nagar', 'sanjay amar'], 28.6630, 77.2930, 'Vishwas Nagar'],
  [['seelampur'], 28.6660, 77.2700, 'Seelampur'],
  [['shastri park'], 28.6680, 77.2500, 'Shastri Park'],
  [['welcome'], 28.6720, 77.2780, 'Welcome'],
  [['usmanpur', 'ushmanpur', 'pusta'], 28.6800, 77.2560, 'Usmanpur'],
  [['gokalpuri', 'gokulpuri'], 28.7000, 77.2860, 'Gokalpuri'],
  [['seemapuri', 'seema puri'], 28.6880, 77.3220, 'Seemapuri'],
  [['panchsheel garden', 'mansarover park', 'mansrover park'], 28.6800, 77.2930, 'Shahdara'],
  [['shahdra', 'shahdara', 'kabool nagar', 'kasturba nagar'], 28.6730, 77.2890, 'Shahdara'],
  // North
  [['majnu ka tilla', 'aruna colony'], 28.7010, 77.2270, 'Majnu ka Tilla'],
  [['gulabi bagh', 'pratap nagar'], 28.6720, 77.1890, 'Gulabi Bagh'],
  [['shahzada bagh'], 28.6750, 77.1700, 'Shahzada Bagh'],
  [['sarai pipal thala', 'adarsh n'], 28.7140, 77.1720, 'Adarsh Nagar'],
  [['azad pur', 'azadpur', 'kela godown'], 28.7070, 77.1760, 'Azadpur'],
  [['wajirpur'], 28.6990, 77.1650, 'Wazirpur'],
  [['britannia chowk', 'britainia chowk', 'keshav puram'], 28.6880, 77.1600, 'Britannia Chowk'],
  [['badli'], 28.7320, 77.1440, 'Badli'],
  [['bawana'], 28.7980, 77.0340, 'Bawana'],
  [['sector-26, rohini', 'rohini sector-26'], 28.7400, 77.0900, 'Rohini Sector 26'],
  [['sector-22 rohini', 'rohini sector 22', 'sector-22, rohini', 'amar vihar'], 28.7210, 77.0660, 'Rohini Sector 22'],
  [['rithala', 'rohini sector 5'], 28.7210, 77.1070, 'Rohini Sector 5'],
  [['avantika'], 28.7080, 77.1150, 'Rohini Avantika'],
  [['deepali chowk'], 28.7010, 77.1270, 'Deepali Chowk'],
  [['kali mandir', 'rohini'], 28.7000, 77.1080, 'Rohini'],
  // West
  [['shivaji park'], 28.6730, 77.1240, 'Shivaji Park'],
  [['madipur', 'sajjan park'], 28.6700, 77.1150, 'Madipur'],
  [['raja garden'], 28.6490, 77.1220, 'Raja Garden'],
  [['hari nagar', 'beri wala bagh'], 28.6260, 77.1060, 'Hari Nagar'],
  [['maya puri', 'khazan basti'], 28.6380, 77.1300, 'Mayapuri'],
  [['raghubir nagar', 'khayala'], 28.6480, 77.1060, 'Raghubir Nagar'],
  [['uttam nagar'], 28.6210, 77.0550, 'Uttam Nagar'],
  [['vikaspuri', 'dhouli piao'], 28.6370, 77.0710, 'Vikaspuri'],
  [['nilothi', 'nangloi'], 28.6800, 77.0650, 'Nangloi'],
  [['mangolpuri', 'mangolpuri.'], 28.6940, 77.0820, 'Mangolpuri'],
  [['udyog'], 28.6830, 77.0800, 'Udyog Nagar'],
  [['nasirpur'], 28.6000, 77.0790, 'Nasirpur'],
  [['goyala'], 28.6100, 77.0000, 'Goyla Dairy'],
  [['dwarka'], 28.5800, 77.0500, 'Dwarka'],
];

/** Connaught Place: centre of the zone wheel and the fallback location. */
export const DELHI_CENTRE = { lat: 28.6315, lon: 77.2167 };

export interface GeoResult {
  lat: number;
  lon: number;
  precision: 'locality' | 'city';
  label: string;
}

export function geocodeShelterName(name: string): GeoResult {
  const n = name.toLowerCase().replace(/\s+/g, ' ');
  for (const [keywords, lat, lon, label] of GAZETTEER) {
    if (keywords.some((k) => n.includes(k))) return { lat, lon, precision: 'locality', label };
  }
  if (n.includes('mangol')) return { lat: 28.694, lon: 77.082, precision: 'locality', label: 'Mangolpuri' };
  return { ...DELHI_CENTRE, precision: 'city', label: 'Delhi (location not matched)' };
}

export function haversineKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Road distance estimate: straight line × 1.3 (labelled approximate wherever shown). */
export const roadKm = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => haversineKm(a, b) * 1.3;

/** Five zones: central within 5 km of Connaught Place, otherwise by bearing. */
export function zoneOf(p: { lat: number; lon: number }): Zone {
  if (haversineKm(p, DELHI_CENTRE) <= 5) return 'central';
  const dy = p.lat - DELHI_CENTRE.lat;
  const dx = (p.lon - DELHI_CENTRE.lon) * Math.cos((DELHI_CENTRE.lat * Math.PI) / 180);
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI; // 0 = east, 90 = north
  if (angle >= 45 && angle < 135) return 'north';
  if (angle >= -45 && angle < 45) return 'east';
  if (angle >= -135 && angle < -45) return 'south';
  return 'west';
}
