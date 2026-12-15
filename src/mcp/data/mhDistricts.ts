export interface DistrictRecord {
  id: string;
  name: string;
  division: 'Konkan' | 'Pune' | 'Nashik' | 'Chhatrapati Sambhajinagar' | 'Amravati' | 'Nagpur';
  /** Polygon area-weighted centroid (kept in sync with centroid_lat/centroid_lon for spatial field indexing). */
  lat: number;
  lon: number;
  /** Area-weighted centroid computed from the real geoBoundaries ADM2 district polygon. */
  centroid_lat: number;
  centroid_lon: number;
  /** Official district headquarters town/city coordinates (used for district-name geocoding fallback). */
  headquarters_lat: number;
  headquarters_lon: number;
  agro_zone: string;
  aquifer: string;
  river_basin: string;
}

export const MH_DISTRICTS: DistrictRecord[] = [
  // Konkan Division (7)
  { id: 'mumbai_city', name: 'Mumbai City', division: 'Konkan', lat: 18.9807, lon: 72.8338, centroid_lat: 18.9807, centroid_lon: 72.8338, headquarters_lat: 18.9388, headquarters_lon: 72.8354, agro_zone: 'North Konkan Coastal Zone', aquifer: 'Coastal Basalt & Alluvium', river_basin: 'Ulhas & Coastal Streams' },
  { id: 'mumbai_suburban', name: 'Mumbai Suburban', division: 'Konkan', lat: 19.1393, lon: 72.8823, centroid_lat: 19.1393, centroid_lon: 72.8823, headquarters_lat: 19.0596, headquarters_lon: 72.8407, agro_zone: 'North Konkan Coastal Zone', aquifer: 'Deccan Basalt & Coastal Alluvium', river_basin: 'Mithi & Ulhas Basins' },
  { id: 'thane', name: 'Thane', division: 'Konkan', lat: 19.3600, lon: 73.3279, centroid_lat: 19.3600, centroid_lon: 73.3279, headquarters_lat: 19.2183, headquarters_lon: 72.9781, agro_zone: 'North Konkan Coastal Zone', aquifer: 'Deccan Basalt Fractured & Coastal Alluvium', river_basin: 'Ulhas & Bhatsa Basins' },
  { id: 'palghar', name: 'Palghar', division: 'Konkan', lat: 19.7913, lon: 73.0165, centroid_lat: 19.7913, centroid_lon: 73.0165, headquarters_lat: 19.6967, headquarters_lon: 72.7699, agro_zone: 'North Konkan Coastal Zone', aquifer: 'Deccan Basalt & Coastal Sediments', river_basin: 'Vaitarna & Surya Basins' },
  { id: 'raigad', name: 'Raigad', division: 'Konkan', lat: 18.5095, lon: 73.2241, centroid_lat: 18.5095, centroid_lon: 73.2241, headquarters_lat: 18.6414, headquarters_lon: 72.8722, agro_zone: 'North Konkan Coastal Zone', aquifer: 'Deccan Basalt & Laterite Coastal Aquifer', river_basin: 'Amba, Kundalika & Savitri Basins' },
  { id: 'ratnagiri', name: 'Ratnagiri', division: 'Konkan', lat: 17.2734, lon: 73.4573, centroid_lat: 17.2734, centroid_lon: 73.4573, headquarters_lat: 16.9902, headquarters_lon: 73.3120, agro_zone: 'South Konkan Coastal Zone', aquifer: 'Lateritic Plateau & Weathered Basalt', river_basin: 'Shastri, Vashishti & Kajali Basins' },
  { id: 'sindhudurg', name: 'Sindhudurg', division: 'Konkan', lat: 16.1332, lon: 73.7400, centroid_lat: 16.1332, centroid_lon: 73.7400, headquarters_lat: 16.1167, headquarters_lon: 73.6833, agro_zone: 'South Konkan Coastal Zone', aquifer: 'Laterite, Precambrians & Coastal Sands', river_basin: 'Karli, Gad & Terekhol Basins' },

  // Pune Division (5)
  { id: 'pune', name: 'Pune', division: 'Pune', lat: 18.5717, lon: 74.0700, centroid_lat: 18.5717, centroid_lon: 74.0700, headquarters_lat: 18.5204, headquarters_lon: 73.8567, agro_zone: 'Western Ghat & Sub-Montane / Plain Transition', aquifer: 'Deccan Basalt Fractured Shallow Aquifer', river_basin: 'Bhima, Mula-Mutha & Indrayani Basins' },
  { id: 'satara', name: 'Satara', division: 'Pune', lat: 17.6661, lon: 74.1734, centroid_lat: 17.6661, centroid_lon: 74.1734, headquarters_lat: 17.6805, headquarters_lon: 74.0183, agro_zone: 'Sub-Montane & Western Maharashtra Plain', aquifer: 'Deccan Basalt Fractured & Lateritic Cap', river_basin: 'Krishna, Koyna & Venna Basins' },
  { id: 'sangli', name: 'Sangli', division: 'Pune', lat: 17.1109, lon: 74.7832, centroid_lat: 17.1109, centroid_lon: 74.7832, headquarters_lat: 16.8524, headquarters_lon: 74.5815, agro_zone: 'Scarcity & Western Plain Transition', aquifer: 'Deccan Basalt Weathered/Vesicular', river_basin: 'Krishna & Warna Basins' },
  { id: 'solapur', name: 'Solapur', division: 'Pune', lat: 17.7920, lon: 75.4847, centroid_lat: 17.7920, centroid_lon: 75.4847, headquarters_lat: 17.6599, headquarters_lon: 75.9064, agro_zone: 'Scarcity Zone (Rain Shadow)', aquifer: 'Deccan Basalt Low-Yield Fractured', river_basin: 'Bhima & Sina Basins' },
  { id: 'kolhapur', name: 'Kolhapur', division: 'Pune', lat: 16.4704, lon: 74.1612, centroid_lat: 16.4704, centroid_lon: 74.1612, headquarters_lat: 16.7050, headquarters_lon: 74.2433, agro_zone: 'Western Ghat & Sub-Montane Zone', aquifer: 'Deccan Basalt & Lateritic Plateau', river_basin: 'Panchganga, Dudhganga & Hiranyakeshi Basins' },

  // Nashik Division (5)
  { id: 'nashik', name: 'Nashik', division: 'Nashik', lat: 20.2597, lon: 74.0726, centroid_lat: 20.2597, centroid_lon: 74.0726, headquarters_lat: 19.9975, headquarters_lon: 73.7898, agro_zone: 'Western Ghat & Scarcity Transition', aquifer: 'Deccan Basalt Multi-Tier Fractured', river_basin: 'Godavari & Girna Basins' },
  { id: 'dhule', name: 'Dhule', division: 'Nashik', lat: 21.1103, lon: 74.6015, centroid_lat: 21.1103, centroid_lon: 74.6015, headquarters_lat: 20.9042, headquarters_lon: 74.7749, agro_zone: 'Scarcity & Khandesh Plain', aquifer: 'Deccan Basalt & Tapi Alluvium', river_basin: 'Tapi & Panjara Basins' },
  { id: 'nandurbar', name: 'Nandurbar', division: 'Nashik', lat: 21.5503, lon: 74.2197, centroid_lat: 21.5503, centroid_lon: 74.2197, headquarters_lat: 21.3700, headquarters_lon: 74.2409, agro_zone: 'Satpura Hill & Tapi Valley Zone', aquifer: 'Deccan Basalt, Bagh Beds & Tapi Alluvium', river_basin: 'Tapi & Narmada Basins' },
  { id: 'jalgaon', name: 'Jalgaon', division: 'Nashik', lat: 20.9386, lon: 75.4882, centroid_lat: 20.9386, centroid_lon: 75.4882, headquarters_lat: 21.0077, headquarters_lon: 75.5626, agro_zone: 'Assured Rainfall Khandesh Zone', aquifer: 'Deep Tapi Alluvium & Deccan Basalt', river_basin: 'Tapi, Girna & Waghur Basins' },
  { id: 'ahilyanagar', name: 'Ahilyanagar', division: 'Nashik', lat: 19.2042, lon: 74.6779, centroid_lat: 19.2042, centroid_lon: 74.6779, headquarters_lat: 19.0948, headquarters_lon: 74.7480, agro_zone: 'Scarcity Zone', aquifer: 'Deccan Basalt Weathered/Jointed', river_basin: 'Godavari, Pravara & Mula Basins' },

  // Chhatrapati Sambhajinagar (Marathwada) Division (8)
  { id: 'chhatrapati_sambhajinagar', name: 'Chhatrapati Sambhajinagar', division: 'Chhatrapati Sambhajinagar', lat: 20.0291, lon: 75.2816, centroid_lat: 20.0291, centroid_lon: 75.2816, headquarters_lat: 19.8762, headquarters_lon: 75.3433, agro_zone: 'Assured Rainfall Central Maharashtra Plateau', aquifer: 'Deccan Basalt Multi-Flow Vesicular', river_basin: 'Godavari & Kham Basins' },
  { id: 'jalna', name: 'Jalna', division: 'Chhatrapati Sambhajinagar', lat: 19.8145, lon: 75.9833, centroid_lat: 19.8145, centroid_lon: 75.9833, headquarters_lat: 19.8347, headquarters_lon: 75.8816, agro_zone: 'Assured Rainfall Plateau', aquifer: 'Deccan Basalt Fractured', river_basin: 'Godavari & Dudhna Basins' },
  { id: 'beed', name: 'Beed', division: 'Chhatrapati Sambhajinagar', lat: 18.9478, lon: 75.8395, centroid_lat: 18.9478, centroid_lon: 75.8395, headquarters_lat: 18.9891, headquarters_lon: 75.7601, agro_zone: 'Scarcity & Assured Transition', aquifer: 'Deccan Basalt Shallow Fractured', river_basin: 'Godavari, Sindphana & Manjra Basins' },
  { id: 'latur', name: 'Latur', division: 'Chhatrapati Sambhajinagar', lat: 18.3748, lon: 76.7617, centroid_lat: 18.3748, centroid_lon: 76.7617, headquarters_lat: 18.4088, headquarters_lon: 76.5604, agro_zone: 'Assured Rainfall Marathwada Plateau', aquifer: 'Deccan Basalt Jointed/Vesicular', river_basin: 'Manjra & Terna Basins' },
  { id: 'dharashiv', name: 'Dharashiv', division: 'Chhatrapati Sambhajinagar', lat: 18.1896, lon: 76.0397, centroid_lat: 18.1896, centroid_lon: 76.0397, headquarters_lat: 18.1860, headquarters_lon: 76.0419, agro_zone: 'Scarcity & Plateau Transition', aquifer: 'Deccan Basalt Shallow Weathered', river_basin: 'Manjra, Sina & Bori Basins' },
  { id: 'nanded', name: 'Nanded', division: 'Chhatrapati Sambhajinagar', lat: 19.1167, lon: 77.6247, centroid_lat: 19.1167, centroid_lon: 77.6247, headquarters_lat: 19.1383, headquarters_lon: 77.3210, agro_zone: 'Moderate-Assured Marathwada Zone', aquifer: 'Deccan Basalt & Granitic Gneiss', river_basin: 'Godavari, Penganga & Manar Basins' },
  { id: 'parbhani', name: 'Parbhani', division: 'Chhatrapati Sambhajinagar', lat: 19.2695, lon: 76.6969, centroid_lat: 19.2695, centroid_lon: 76.6969, headquarters_lat: 19.2608, headquarters_lon: 76.7748, agro_zone: 'Assured Rainfall Plateau', aquifer: 'Deccan Basalt Fractured', river_basin: 'Godavari & Purna Basins' },
  { id: 'hingoli', name: 'Hingoli', division: 'Chhatrapati Sambhajinagar', lat: 19.6453, lon: 77.1061, centroid_lat: 19.6453, centroid_lon: 77.1061, headquarters_lat: 19.7174, headquarters_lon: 77.1494, agro_zone: 'Moderate-Assured Plateau', aquifer: 'Deccan Basalt Fractured', river_basin: 'Penganga & Kayadhu Basins' },

  // Amravati (Western Vidarbha) Division (5)
  { id: 'amravati', name: 'Amravati', division: 'Amravati', lat: 21.1886, lon: 77.5724, centroid_lat: 21.1886, centroid_lon: 77.5724, headquarters_lat: 20.9320, headquarters_lon: 77.7523, agro_zone: 'Central Vidarbha Moderate Rainfall', aquifer: 'Purna Alluvium (Saline/Fresh) & Deccan Basalt', river_basin: 'Purna, Tapi & Wardha Basins' },
  { id: 'akola', name: 'Akola', division: 'Amravati', lat: 20.7495, lon: 77.0539, centroid_lat: 20.7495, centroid_lon: 77.0539, headquarters_lat: 20.7002, headquarters_lon: 77.0082, agro_zone: 'Assured Rainfall Vidarbha Zone', aquifer: 'Purna Valley Alluvium & Basalt', river_basin: 'Purna & Morna Basins' },
  { id: 'buldhana', name: 'Buldhana', division: 'Amravati', lat: 20.5117, lon: 76.4090, centroid_lat: 20.5117, centroid_lon: 76.4090, headquarters_lat: 20.5292, headquarters_lon: 76.1842, agro_zone: 'Assured Rainfall Buldhana Plateau', aquifer: 'Deccan Basalt & Purna Alluvium', river_basin: 'Purna & Penganga Basins' },
  { id: 'washim', name: 'Washim', division: 'Amravati', lat: 20.2401, lon: 77.2205, centroid_lat: 20.2401, centroid_lon: 77.2205, headquarters_lat: 20.1119, headquarters_lon: 77.1317, agro_zone: 'Moderate Rainfall Plateau', aquifer: 'Deccan Basalt Fractured', river_basin: 'Penganga & Katepurna Basins' },
  { id: 'yavatmal', name: 'Yavatmal', division: 'Amravati', lat: 20.0845, lon: 78.1628, centroid_lat: 20.0845, centroid_lon: 78.1628, headquarters_lat: 20.3899, headquarters_lon: 78.1307, agro_zone: 'Moderate Rainfall Central Vidarbha', aquifer: 'Deccan Basalt, Vindhyan Limestone & Gondwana', river_basin: 'Wardha & Penganga Basins' },

  // Nagpur (Eastern Vidarbha) Division (6)
  { id: 'nagpur', name: 'Nagpur', division: 'Nagpur', lat: 21.1769, lon: 79.0880, centroid_lat: 21.1769, centroid_lon: 79.0880, headquarters_lat: 21.1458, headquarters_lon: 79.0882, agro_zone: 'Central-Eastern Vidarbha Moderate Rainfall', aquifer: 'Deccan Basalt, Gondwana Sandstone & Archaean Gneiss', river_basin: 'Kanhan, Pench & Wainganga Basins' },
  { id: 'wardha', name: 'Wardha', division: 'Nagpur', lat: 20.7963, lon: 78.5882, centroid_lat: 20.7963, centroid_lon: 78.5882, headquarters_lat: 20.7453, headquarters_lon: 78.6022, agro_zone: 'Central Vidarbha Moderate Rainfall', aquifer: 'Deccan Basalt Weathered/Vesicular', river_basin: 'Wardha & Wenna Basins' },
  { id: 'bhandara', name: 'Bhandara', division: 'Nagpur', lat: 21.1101, lon: 79.7675, centroid_lat: 21.1101, centroid_lon: 79.7675, headquarters_lat: 21.1702, headquarters_lon: 79.6489, agro_zone: 'Eastern Vidarbha High Rainfall Zone', aquifer: 'Sakoli Metamorphics, Granitic Gneiss & Alluvium', river_basin: 'Wainganga Basin' },
  { id: 'gondia', name: 'Gondia', division: 'Nagpur', lat: 21.1667, lon: 80.2208, centroid_lat: 21.1667, centroid_lon: 80.2208, headquarters_lat: 21.4549, headquarters_lon: 80.1961, agro_zone: 'Eastern Vidarbha High Rainfall Zone', aquifer: 'Crystalline Gneiss, Sakoli Schist & Alluvium', river_basin: 'Wainganga & Bagh Basins' },
  { id: 'chandrapur', name: 'Chandrapur', division: 'Nagpur', lat: 20.1185, lon: 79.4443, centroid_lat: 20.1185, centroid_lon: 79.4443, headquarters_lat: 19.9615, headquarters_lon: 79.2961, agro_zone: 'Eastern Vidarbha High Rainfall Zone', aquifer: 'Gondwana Sandstone, Vindhyan Limestone & Crystalline', river_basin: 'Wardha, Irai & Wainganga Basins' },
  { id: 'gadchiroli', name: 'Gadchiroli', division: 'Nagpur', lat: 19.7855, lon: 80.2413, centroid_lat: 19.7855, centroid_lon: 80.2413, headquarters_lat: 20.1809, headquarters_lon: 80.0032, agro_zone: 'Eastern Vidarbha High Rainfall Forest Zone', aquifer: 'Archaean Crystalline Gneiss, Proterozoic & Gondwana', river_basin: 'Wainganga, Pranhita & Indravati Basins' },
];

export const DISTRICT_ALIASES: Record<string, string> = {
  ahmednagar: 'ahilyanagar',
  ahmadnagar: 'ahilyanagar',
  aurangabad: 'chhatrapati_sambhajinagar',
  sambhajinagar: 'chhatrapati_sambhajinagar',
  'chhatrapati sambhajinagar': 'chhatrapati_sambhajinagar',
  osmanabad: 'dharashiv',
  mumbai: 'mumbai_city',
  bombay: 'mumbai_city',
  'mumbai suburban': 'mumbai_suburban',
  'bombay suburban': 'mumbai_suburban',
  raighar: 'raigad',
  raigarh: 'raigad',
  bid: 'beed',
  buldana: 'buldhana',
  gondiya: 'gondia',
  nasik: 'nashik',
  poona: 'pune',
  sholapur: 'solapur',
  yeotmal: 'yavatmal',
};
