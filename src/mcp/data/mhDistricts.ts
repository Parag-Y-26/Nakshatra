export interface DistrictRecord {
  id: string;
  name: string;
  division: 'Konkan' | 'Pune' | 'Nashik' | 'Aurangabad' | 'Amravati' | 'Nagpur';
  lat: number;
  lon: number;
  agro_zone: string;
  aquifer: string;
  river_basin: string;
}

export const MH_DISTRICTS: DistrictRecord[] = [
  { id: 'mumbai_city', name: 'Mumbai City', division: 'Konkan', lat: 18.9388, lon: 72.8354, agro_zone: 'North Konkan Coastal Zone', aquifer: 'Deccan Basalt & Coastal Alluvium', river_basin: 'West-flowing Konkan Rivers (Mithi)' },
  { id: 'mumbai_suburban', name: 'Mumbai Suburban', division: 'Konkan', lat: 19.1136, lon: 72.8697, agro_zone: 'North Konkan Coastal Zone', aquifer: 'Deccan Basalt & Coastal Alluvium', river_basin: 'Mithi & Oshiwara Coastal Basins' },
  { id: 'thane', name: 'Thane', division: 'Konkan', lat: 19.2183, lon: 72.9781, agro_zone: 'North Konkan Coastal Zone', aquifer: 'Fractured Deccan Basalt', river_basin: 'Ulhas & Bhatsa Basins' },
  { id: 'palghar', name: 'Palghar', division: 'Konkan', lat: 19.6967, lon: 72.7699, agro_zone: 'North Konkan Coastal Zone', aquifer: 'Deccan Basalt & Coastal Laterite', river_basin: 'Vaitarna & Surya Basins' },
  { id: 'raigad', name: 'Raigad', division: 'Konkan', lat: 18.5158, lon: 73.1822, agro_zone: 'North Konkan Coastal Zone', aquifer: 'Weathered Deccan Basalt & Coastal Laterite', river_basin: 'Amba, Kundalika & Savitri Basins' },
  { id: 'ratnagiri', name: 'Ratnagiri', division: 'Konkan', lat: 17.2826, lon: 73.4570, agro_zone: 'South Konkan Coastal Zone', aquifer: 'Lateritic Plateau & Weathered Basalt', river_basin: 'Shastri, Vashishti & Kajali Basins' },
  { id: 'sindhudurg', name: 'Sindhudurg', division: 'Konkan', lat: 16.3492, lon: 73.5594, agro_zone: 'South Konkan Coastal Zone', aquifer: 'Laterite & Precambrian Metamorphics', river_basin: 'Gad, Karli & Terekhol Basins' },
  { id: 'pune', name: 'Pune', division: 'Pune', lat: 18.5204, lon: 73.8567, agro_zone: 'Western Ghat & Sub-Montane / Plain Transition', aquifer: 'Deccan Basalt Fractured Shallow Aquifer', river_basin: 'Bhima, Mula-Mutha & Indrayani Basins' },
  { id: 'satara', name: 'Satara', division: 'Pune', lat: 17.6805, lon: 74.0183, agro_zone: 'Western Ghat & Sub-Montane Zone', aquifer: 'Deccan Trap Vesicular & Fractured Basalt', river_basin: 'Upper Krishna & Koyna Basins' },
  { id: 'sangli', name: 'Sangli', division: 'Pune', lat: 16.8524, lon: 74.5815, agro_zone: 'Western Maharashtra Plain & Scarcity Zone', aquifer: 'Deccan Basalt Multi-Aquifer System', river_basin: 'Krishna & Warna Basins' },
  { id: 'solapur', name: 'Solapur', division: 'Pune', lat: 17.6599, lon: 75.9064, agro_zone: 'Scarcity Zone (Drought-Prone Plateau)', aquifer: 'Weathered & Jointed Deccan Basalt', river_basin: 'Bhima & Sina Basins' },
  { id: 'kolhapur', name: 'Kolhapur', division: 'Pune', lat: 16.7050, lon: 74.2433, agro_zone: 'Sub-Montane & Western Ghat Zone', aquifer: 'Deccan Basalt & High-Level Laterite', river_basin: 'Panchganga & Dudhganga (Krishna Basin)' },
  { id: 'nashik', name: 'Nashik', division: 'Nashik', lat: 19.9975, lon: 73.7898, agro_zone: 'Western Ghat & Western Maharashtra Plain', aquifer: 'Deccan Trap Basalt Flows', river_basin: 'Upper Godavari & Girna Basins' },
  { id: 'dhule', name: 'Dhule', division: 'Nashik', lat: 20.9042, lon: 74.7749, agro_zone: 'Scarcity & Western Plain Zone', aquifer: 'Deccan Basalt & Tapi Alluvium', river_basin: 'Tapi & Panzara Basins' },
  { id: 'nandurbar', name: 'Nandurbar', division: 'Nashik', lat: 21.3708, lon: 74.2409, agro_zone: 'Satpura Foothill & Western Transition', aquifer: 'Satpura Deccan Basalt & Tapi Alluvium', river_basin: 'Narmada & Tapi Basins' },
  { id: 'jalgaon', name: 'Jalgaon', division: 'Nashik', lat: 21.0077, lon: 75.5626, agro_zone: 'Assured Rainfall & Tapi Alluvial Zone', aquifer: 'Tapi Quaternary Alluvium & Deccan Basalt', river_basin: 'Tapi, Girna & Waghur Basins' },
  { id: 'ahilyanagar', name: 'Ahilyanagar', division: 'Nashik', lat: 19.0948, lon: 74.7480, agro_zone: 'Scarcity Zone', aquifer: 'Jointed Deccan Basalt', river_basin: 'Godavari, Pravara & Mula Basins' },
  { id: 'chhatrapati_sambhajinagar', name: 'Chhatrapati Sambhajinagar', division: 'Aurangabad', lat: 19.8762, lon: 75.3433, agro_zone: 'Assured Rainfall Marathwada Zone', aquifer: 'Deccan Trap Basalt', river_basin: 'Godavari & Kham Basins' },
  { id: 'jalna', name: 'Jalna', division: 'Aurangabad', lat: 19.8347, lon: 75.8816, agro_zone: 'Assured Rainfall Marathwada Zone', aquifer: 'Deccan Trap Basalt', river_basin: 'Godavari & Dudhna Basins' },
  { id: 'beed', name: 'Beed', division: 'Aurangabad', lat: 18.9891, lon: 75.7601, agro_zone: 'Scarcity Marathwada Zone', aquifer: 'Weathered Deccan Basalt', river_basin: 'Godavari & Manjra Basins' },
  { id: 'latur', name: 'Latur', division: 'Aurangabad', lat: 18.4088, lon: 76.5604, agro_zone: 'Assured Rainfall Zone', aquifer: 'Deccan Basalt Fractured System', river_basin: 'Manjra & Terna Basins' },
  { id: 'dharashiv', name: 'Dharashiv', division: 'Aurangabad', lat: 18.1861, lon: 76.0419, agro_zone: 'Scarcity Zone', aquifer: 'Deccan Basalt', river_basin: 'Sina & Manjra Basins' },
  { id: 'nanded', name: 'Nanded', division: 'Aurangabad', lat: 19.1383, lon: 77.3210, agro_zone: 'Assured Rainfall Zone', aquifer: 'Deccan Basalt & Granitic Gneiss (East)', river_basin: 'Godavari & Penganga Basins' },
  { id: 'parbhani', name: 'Parbhani', division: 'Aurangabad', lat: 19.2608, lon: 76.7748, agro_zone: 'Assured Rainfall Zone', aquifer: 'Deccan Basalt', river_basin: 'Godavari & Purna Basins' },
  { id: 'hingoli', name: 'Hingoli', division: 'Aurangabad', lat: 19.7174, lon: 77.1494, agro_zone: 'Assured Rainfall Zone', aquifer: 'Deccan Basalt', river_basin: 'Penganga & Kayadhu Basins' },
  { id: 'amravati', name: 'Amravati', division: 'Amravati', lat: 20.9320, lon: 77.7523, agro_zone: 'Central Vidarbha Moderate Rainfall Zone', aquifer: 'Purna Alluvium (Saline Belt) & Deccan Basalt', river_basin: 'Purna & Wardha Basins' },
  { id: 'akola', name: 'Akola', division: 'Amravati', lat: 20.7002, lon: 77.0082, agro_zone: 'Central Vidarbha Moderate Rainfall Zone', aquifer: 'Purna Basin Alluvium & Deccan Basalt', river_basin: 'Purna & Morna Basins' },
  { id: 'buldhana', name: 'Buldhana', division: 'Amravati', lat: 20.5292, lon: 76.1842, agro_zone: 'Assured Rainfall Zone', aquifer: 'Deccan Basalt & Purna Alluvium', river_basin: 'Purna & Penganga Basins' },
  { id: 'washim', name: 'Washim', division: 'Amravati', lat: 20.1119, lon: 77.1313, agro_zone: 'Central Vidarbha Moderate Rainfall Zone', aquifer: 'Deccan Basalt', river_basin: 'Penganga & Katepurna Basins' },
  { id: 'yavatmal', name: 'Yavatmal', division: 'Amravati', lat: 20.3888, lon: 78.1204, agro_zone: 'Central Vidarbha Moderate Rainfall Zone', aquifer: 'Deccan Basalt & Penganga Limestone', river_basin: 'Wardha & Penganga Basins' },
  { id: 'nagpur', name: 'Nagpur', division: 'Nagpur', lat: 21.1458, lon: 79.0882, agro_zone: 'Central Vidarbha Zone', aquifer: 'Deccan Basalt, Gondwana Sandstone & Crystalline Gneiss', river_basin: 'Kanhan, Pench & Wainganga Basins' },
  { id: 'wardha', name: 'Wardha', division: 'Nagpur', lat: 20.7453, lon: 78.6022, agro_zone: 'Central Vidarbha Zone', aquifer: 'Deccan Basalt', river_basin: 'Wardha & Dham Basins' },
  { id: 'bhandara', name: 'Bhandara', division: 'Nagpur', lat: 21.1669, lon: 79.6500, agro_zone: 'Eastern Vidarbha High Rainfall Zone', aquifer: 'Archaean Crystalline Gneiss & Schist', river_basin: 'Wainganga Basin' },
  { id: 'gondia', name: 'Gondia', division: 'Nagpur', lat: 21.4624, lon: 80.2210, agro_zone: 'Eastern Vidarbha High Rainfall Zone', aquifer: 'Crystalline Metamorphics & Alluvium', river_basin: 'Wainganga & Bagh Basins' },
  { id: 'chandrapur', name: 'Chandrapur', division: 'Nagpur', lat: 20.0968, lon: 79.5046, agro_zone: 'Eastern Vidarbha High Rainfall Zone', aquifer: 'Gondwana Sandstone, Vindhyan Limestone & Crystalline', river_basin: 'Wardha, Irai & Wainganga Basins' },
  { id: 'gadchiroli', name: 'Gadchiroli', division: 'Nagpur', lat: 20.1809, lon: 80.0046, agro_zone: 'Eastern Vidarbha High Rainfall Zone', aquifer: 'Archaean Crystalline Gneiss & Proterozoic Sediments', river_basin: 'Wainganga, Pranhita & Indravati Basins' },
];

export const DISTRICT_ALIASES: Record<string, string> = {
  ahmednagar: 'ahilyanagar',
  ahmadnagar: 'ahilyanagar',
  aurangabad: 'chhatrapati_sambhajinagar',
  sambhajinagar: 'chhatrapati_sambhajinagar',
  osmanabad: 'dharashiv',
  mumbai: 'mumbai_city',
  raigarh: 'raigad',
  gondiya: 'gondia',
  buldana: 'buldhana',
  yeotmal: 'yavatmal',
};
