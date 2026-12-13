import { isPointInMaharashtra } from '../geo';

export { isPointInMaharashtra };

/**
 * Georeferenced Maharashtra Geographic Boundary, DGM/IBM/GSI Mineral Deposit Atlas,
 * Protected Forest Reserves, Major Reservoirs/Rivers, and 36-District IMD Rainfall Normals.
 *
 * Every coordinate below corresponds to a real geographic location in Maharashtra, India,
 * ensuring terrestrial map layers clip strictly to Maharashtra land (zero Arabian Sea bleed)
 * and display actual documented formations rather than synthetic procedural noise.
 */

export interface MineralDepositSite {
  id: string;
  name: string;
  district: string;
  commodity: 'Coal' | 'Iron Ore' | 'Manganese' | 'Bauxite' | 'Limestone' | 'Silica Sand' | 'Chromite' | 'Kyanite' | 'Copper' | 'Dolomite' | 'Zeolite';
  lat: number;
  lon: number;
  radiusKm: number;
  tier: 'major' | 'moderate';
  authority: string;
}

export interface ForestReserveSite {
  id: string;
  name: string;
  district: string;
  kind: 'Tiger Reserve' | 'National Park' | 'Wildlife Sanctuary' | 'Biosphere / Ghat Reserve';
  lat: number;
  lon: number;
  radiusKm: number;
}

export interface WaterBodySite {
  id: string;
  name: string;
  district: string;
  kind: 'Major Dam / Reservoir' | 'River Basin';
  lat: number;
  lon: number;
  radiusKm: number;
}

/**
 * Real simplified Maharashtra outer state boundary outline [lon, lat] derived from
 * geoBoundaries gbOpen IND ADM1 (CC BY 2.5 IN), used solely for visual canvas outline clipping.
 * All geographic point-in-Maharashtra checks use `isPointInMaharashtra` from `../geo`
 * (backed by the exact union of all 36 ADM2 district polygons).
 */
export const MAHARASHTRA_POLYGON: ReadonlyArray<readonly [number, number]> = [
  [77.5514, 18.2919], [77.5705, 18.3181], [77.5202, 18.3572], [77.5567, 18.4192],
  [77.5275, 18.4421], [77.5853, 18.4468], [77.5486, 18.4686], [77.6032, 18.4768],
  [77.5964, 18.5489], [77.7385, 18.5568], [77.7535, 18.7010], [77.7873, 18.6826],
  [77.8400, 18.8048], [77.9486, 18.8298], [77.8433, 18.9087], [77.8586, 18.9491],
  [77.7715, 18.9792], [77.7620, 19.0318], [77.8100, 19.1047], [77.8504, 19.0886],
  [77.8477, 19.1896], [77.9076, 19.2682], [77.8635, 19.3042], [77.9451, 19.3424],
  [78.0416, 19.2434], [78.1753, 19.2376], [78.1762, 19.4123], [78.3044, 19.4561],
  [78.2743, 19.5540], [78.3056, 19.6071], [78.2627, 19.6651], [78.3432, 19.7132],
  [78.3647, 19.7812], [78.2861, 19.8479], [78.3172, 19.9163], [78.4903, 19.7927],
  [78.5520, 19.8241], [78.8410, 19.7619], [78.8519, 19.6584], [78.9556, 19.6558],
  [78.9728, 19.5824], [78.9405, 19.5519], [79.0980, 19.5320], [79.1903, 19.4590],
  [79.2236, 19.4691], [79.2436, 19.6167], [79.4714, 19.5002], [79.5399, 19.5547],
  [79.5962, 19.5073], [79.6294, 19.5740], [79.7786, 19.5997], [79.9448, 19.4698],
  [79.9779, 19.4004], [79.9245, 19.2257], [79.9459, 19.1695], [79.8584, 19.1024],
  [79.8711, 19.0410], [79.9403, 19.0326], [79.9616, 18.8667], [79.9205, 18.8111],
  [80.1181, 18.6805], [80.2729, 18.7230], [80.2452, 18.7655], [80.3545, 18.8266],
  [80.2709, 18.9384], [80.2733, 18.9930], [80.3939, 19.2448], [80.5732, 19.4023],
  [80.6127, 19.3094], [80.6800, 19.3302], [80.6898, 19.2868], [80.7570, 19.2896],
  [80.8530, 19.3639], [80.8134, 19.4336], [80.8984, 19.4818], [80.8360, 19.5664],
  [80.6654, 19.6117], [80.6764, 19.6994], [80.5526, 19.7654], [80.5463, 19.8183],
  [80.4806, 19.8275], [80.4890, 19.7703], [80.4017, 19.7961], [80.5058, 19.8705],
  [80.4113, 19.9384], [80.5299, 19.9393], [80.5568, 20.0717], [80.5056, 20.1445],
  [80.4018, 20.1473], [80.3953, 20.2449], [80.6247, 20.3281], [80.5915, 20.3930],
  [80.6319, 20.5983], [80.5209, 20.5805], [80.4810, 20.6184], [80.5875, 20.6859],
  [80.5461, 20.9349], [80.4637, 20.9291], [80.4242, 21.0096], [80.4643, 21.1749],
  [80.6148, 21.2272], [80.6796, 21.2988], [80.6631, 21.3344], [80.5999, 21.3268],
  [80.5276, 21.3948], [80.4123, 21.3766], [80.3765, 21.5233], [80.2533, 21.6248],
  [80.1928, 21.6355], [80.0667, 21.5541], [79.9359, 21.5561], [79.8912, 21.5180],
  [79.7376, 21.6039], [79.5406, 21.5427], [79.4962, 21.6740], [79.2312, 21.7223],
  [79.2239, 21.6486], [79.1550, 21.6600], [79.1684, 21.6372], [79.0936, 21.5980],
  [78.9984, 21.6190], [78.9141, 21.5890], [78.9367, 21.4857], [78.7762, 21.4644],
  [78.7509, 21.4930], [78.7282, 21.4622], [78.5118, 21.5285], [78.4514, 21.4965],
  [78.4275, 21.5989], [78.3874, 21.6148], [78.3633, 21.5749], [78.2665, 21.5917],
  [78.1820, 21.5566], [78.1763, 21.4991], [77.9411, 21.3857], [77.8012, 21.4095],
  [77.7371, 21.3622], [77.6918, 21.3975], [77.5874, 21.3627], [77.5321, 21.4191],
  [77.4886, 21.3742], [77.4256, 21.5378], [77.6118, 21.5385], [77.5770, 21.5549],
  [77.5438, 21.7038], [77.4791, 21.7700], [77.2898, 21.7602], [77.2869, 21.7218],
  [77.2104, 21.6896], [77.1761, 21.7257], [77.0732, 21.7194], [76.9019, 21.5969],
  [76.7952, 21.5939], [76.7633, 21.5208], [76.7858, 21.4650], [76.6215, 21.3322],
  [76.6627, 21.2759], [76.6232, 21.1849], [76.4924, 21.1935], [76.4556, 21.1076],
  [76.3762, 21.0730], [76.1666, 21.0789], [76.1102, 21.1612], [76.1764, 21.1840],
  [76.0956, 21.3711], [75.2996, 21.3846], [75.2954, 21.4135], [75.1299, 21.4471],
  [75.0517, 21.5665], [74.9018, 21.6292], [74.7830, 21.6106], [74.5821, 21.6649],
  [74.5054, 21.7261], [74.5242, 21.9112], [74.4394, 21.9767], [74.4435, 22.0232],
  [74.3866, 22.0338], [74.2810, 21.9330], [74.1283, 21.9497], [73.7957, 21.8243],
  [73.8944, 21.6759], [73.7806, 21.6285], [73.8534, 21.4973], [74.1577, 21.5687],
  [74.1953, 21.5319], [74.2949, 21.5690], [74.3317, 21.5439], [74.2534, 21.4676],
  [74.1007, 21.4476], [74.0631, 21.4746], [74.0447, 21.4191], [73.9387, 21.4048],
  [73.9420, 21.2991], [73.8227, 21.2707], [73.8157, 21.1739], [73.7188, 21.1396],
  [73.5772, 21.1706], [73.6182, 21.1183], [73.8076, 21.0846], [73.7999, 21.0386],
  [73.9011, 20.9821], [73.9422, 20.7423], [73.8121, 20.6922], [73.8384, 20.6205],
  [73.7447, 20.5648], [73.6524, 20.5645], [73.5996, 20.6368], [73.5207, 20.6787],
  [73.4893, 20.6557], [73.4496, 20.7176], [73.3920, 20.6460], [73.4939, 20.5382],
  [73.3798, 20.3934], [73.4185, 20.3304], [73.4166, 20.1982], [73.2995, 20.2095],
  [73.1789, 20.0471], [73.0643, 20.0985], [73.0396, 20.0671], [73.0115, 20.1346],
  [72.9615, 20.1312], [72.9627, 20.2097], [72.8705, 20.2281], [72.8160, 20.1842],
  [72.8244, 20.1421], [72.7375, 20.1348], [72.7081, 20.0711], [72.7164, 19.9735],
  [72.7658, 19.9822], [72.7754, 19.9010], [72.7574, 19.8822], [72.7210, 19.9680],
  [72.6900, 19.9586], [72.6637, 19.9337], [72.7001, 19.8591], [72.6546, 19.8363],
  [72.7189, 19.6337], [72.7479, 19.6473], [72.7294, 19.6016], [72.7725, 19.6357],
  [72.7891, 19.5972], [72.7159, 19.5922], [72.7187, 19.5397], [72.7728, 19.4876],
  [72.7443, 19.4619], [72.8000, 19.3299], [72.7817, 19.1583], [72.8382, 19.0485],
  [72.7926, 18.9396], [72.8234, 18.9414], [72.8036, 18.9030], [72.8684, 18.7996],
  [72.8655, 18.6519], [72.9337, 18.5405], [72.8960, 18.4725], [72.9121, 18.3620],
  [73.0287, 18.2643], [73.0448, 18.3131], [73.1130, 18.3295], [73.0828, 18.3118],
  [73.1027, 18.2654], [73.0504, 18.2970], [73.1056, 18.1409], [72.9640, 18.2804],
  [72.9356, 18.2810], [72.9320, 18.2192], [72.9836, 18.1948], [72.9898, 18.0563],
  [73.1447, 17.7221], [73.1148, 17.6844], [73.1771, 17.5826], [73.1376, 17.5565],
  [73.2116, 17.4375], [73.1677, 17.4044], [73.2442, 17.3216], [73.2494, 17.2809],
  [73.1898, 17.2988], [73.2896, 17.1153], [73.2556, 17.0271], [73.2960, 16.9844],
  [73.2768, 16.8920], [73.3032, 16.8914], [73.3055, 16.7302], [73.3516, 16.6230],
  [73.3167, 16.6018], [73.3158, 16.5129], [73.3519, 16.4436], [73.3856, 16.4493],
  [73.3558, 16.4422], [73.3662, 16.3967], [73.4992, 16.4182], [73.3682, 16.3639],
  [73.4387, 16.3719], [73.3854, 16.3371], [73.4102, 16.2742], [73.4493, 16.3090],
  [73.4117, 16.2727], [73.4572, 16.0538], [73.5104, 15.9373], [73.5887, 15.9098],
  [73.6754, 15.7270], [73.8231, 15.7399], [73.8565, 15.8008], [73.8752, 15.7507],
  [73.9387, 15.7427], [73.9676, 15.6302], [74.0211, 15.6061], [74.1131, 15.6460],
  [74.0882, 15.6725], [74.1258, 15.6810], [74.1222, 15.7208], [74.2090, 15.7813],
  [74.2454, 15.7433], [74.3585, 15.7749], [74.3832, 15.8491], [74.3383, 15.8549],
  [74.3687, 15.8944], [74.4062, 15.8554], [74.3869, 15.9050], [74.4633, 16.0429],
  [74.3614, 16.0539], [74.4277, 16.1120], [74.4830, 16.0901], [74.5078, 16.2031],
  [74.4145, 16.2827], [74.3250, 16.2718], [74.3173, 16.3810], [74.3535, 16.3664],
  [74.3638, 16.4051], [74.2894, 16.4630], [74.2910, 16.5049], [74.2475, 16.4969],
  [74.2781, 16.5045], [74.2642, 16.5398], [74.3062, 16.5037], [74.3158, 16.5545],
  [74.3799, 16.5286], [74.3967, 16.5833], [74.4668, 16.6068], [74.4688, 16.6638],
  [74.5446, 16.6355], [74.5686, 16.5539], [74.6871, 16.6068], [74.6536, 16.6388],
  [74.6911, 16.7155], [74.9195, 16.7725], [74.9016, 16.8626], [74.9637, 16.9097],
  [74.9318, 16.9448], [75.0894, 16.9516], [75.1366, 16.8745], [75.2143, 16.8417],
  [75.2821, 16.8803], [75.2797, 16.9566], [75.4656, 16.9884], [75.4891, 16.9444],
  [75.5677, 16.9658], [75.5732, 17.0096], [75.6704, 16.9621], [75.6698, 17.0382],
  [75.6411, 17.0376], [75.6724, 17.1160], [75.6254, 17.1740], [75.6578, 17.2632],
  [75.5742, 17.3833], [75.6136, 17.3919], [75.6331, 17.4772], [75.7930, 17.3697],
  [75.8215, 17.4212], [75.8609, 17.3856], [75.8843, 17.4180], [75.9309, 17.3226],
  [76.0144, 17.3535], [76.0792, 17.3316], [76.1190, 17.3705], [76.1764, 17.3008],
  [76.1704, 17.3526], [76.2429, 17.3788], [76.2764, 17.3346], [76.3454, 17.3545],
  [76.3832, 17.3145], [76.4092, 17.3714], [76.3635, 17.3777], [76.3716, 17.4364],
  [76.3333, 17.4339], [76.3756, 17.4902], [76.3458, 17.4925], [76.3313, 17.5974],
  [76.4197, 17.6037], [76.4293, 17.6450], [76.4898, 17.6605], [76.5233, 17.7598],
  [76.5728, 17.7605], [76.5821, 17.7057], [76.6154, 17.7704], [76.6909, 17.6810],
  [76.7141, 17.7809], [76.7905, 17.8263], [76.7385, 17.8567], [76.7400, 17.8997],
  [76.8067, 17.8706], [76.9190, 17.9160], [76.9057, 18.0097], [76.9664, 18.0982],
  [76.9206, 18.1182], [76.9520, 18.1881], [77.1116, 18.1558], [77.0977, 18.1967],
  [77.1516, 18.2170], [77.1749, 18.2849], [77.2131, 18.2803], [77.2418, 18.4126],
  [77.3199, 18.4580], [77.4141, 18.3931], [77.3658, 18.3071], [77.4377, 18.3103],
  [77.4651, 18.2625], [77.5127, 18.3096], [77.5514, 18.2919],
];

/**
 * Real georeferenced DGM Maharashtra / IBM / GSI Mineral Deposit Atlas.
 * Coordinates match real documented coalfields, iron ore mines, manganese belts,
 * bauxite plateaus, limestone belts, silica sand belts, and Sakoli metamorphic deposits.
 */
export const MH_MINERAL_DEPOSITS: readonly MineralDepositSite[] = [
  // Wardha Valley & Kamptee Coalfields (Chandrapur, Yavatmal, Nagpur)
  { id: 'coal_ballarpur', name: 'Ballarpur–Wardha Coalfield', district: 'Chandrapur', commodity: 'Coal', lat: 19.85, lon: 79.35, radiusKm: 28, tier: 'major', authority: 'DGM Maharashtra / WCL / GSI' },
  { id: 'coal_ghugus', name: 'Ghugus–Majri Coal Belt', district: 'Chandrapur', commodity: 'Coal', lat: 19.93, lon: 79.13, radiusKm: 24, tier: 'major', authority: 'DGM Maharashtra / WCL' },
  { id: 'coal_chandrapur', name: 'Durgapur–Padmapur Coalfield', district: 'Chandrapur', commodity: 'Coal', lat: 20.02, lon: 79.32, radiusKm: 22, tier: 'major', authority: 'DGM Maharashtra / WCL' },
  { id: 'coal_wani', name: 'Wani–Rajur Coalfield', district: 'Yavatmal', commodity: 'Coal', lat: 20.06, lon: 78.95, radiusKm: 24, tier: 'major', authority: 'DGM Maharashtra / IBM' },
  { id: 'coal_umrer', name: 'Umrer–Makardhokra Coalfield', district: 'Nagpur', commodity: 'Coal', lat: 20.85, lon: 79.32, radiusKm: 22, tier: 'major', authority: 'DGM Maharashtra / WCL' },
  { id: 'coal_kamptee', name: 'Kamptee–Saoner Coalfield', district: 'Nagpur', commodity: 'Coal', lat: 21.28, lon: 79.12, radiusKm: 22, tier: 'major', authority: 'DGM Maharashtra / GSI' },

  // Iron Ore Belts (Gadchiroli Surjagarh, Chandrapur Lohara, Sindhudurg Redi)
  { id: 'iron_surjagarh', name: 'Surjagarh Hematite Iron Ore', district: 'Gadchiroli', commodity: 'Iron Ore', lat: 19.63, lon: 80.32, radiusKm: 32, tier: 'major', authority: 'DGM Maharashtra / IBM' },
  { id: 'iron_lohara', name: 'Lohara–Asola Iron Ore Belt', district: 'Chandrapur', commodity: 'Iron Ore', lat: 20.38, lon: 79.72, radiusKm: 20, tier: 'major', authority: 'DGM Maharashtra / GSI' },
  { id: 'iron_redi', name: 'Redi–Vengurla Iron Ore Belt', district: 'Sindhudurg', commodity: 'Iron Ore', lat: 15.75, lon: 73.68, radiusKm: 18, tier: 'major', authority: 'DGM Maharashtra / IBM' },
  { id: 'iron_deulgaon', name: 'Deulgaon–Khursipar Iron Ore', district: 'Gondia', commodity: 'Iron Ore', lat: 20.92, lon: 80.18, radiusKm: 18, tier: 'moderate', authority: 'DGM Maharashtra' },

  // Nagpur–Bhandara Manganese & Sakoli Metamorphic Belt
  { id: 'mn_mansar', name: 'Mansar–Kandri Manganese Belt', district: 'Nagpur', commodity: 'Manganese', lat: 21.40, lon: 79.26, radiusKm: 24, tier: 'major', authority: 'MOIL / IBM / GSI' },
  { id: 'mn_gumgaon', name: 'Gumgaon–Parseoni Manganese', district: 'Nagpur', commodity: 'Manganese', lat: 21.41, lon: 79.02, radiusKm: 20, tier: 'major', authority: 'MOIL / DGM Maharashtra' },
  { id: 'mn_dongri', name: 'Dongri Buzurg–Chikla Manganese', district: 'Bhandara', commodity: 'Manganese', lat: 21.55, lon: 79.68, radiusKm: 26, tier: 'major', authority: 'MOIL / IBM' },
  { id: 'ky_pohara', name: 'Pohara–Dahegaon Kyanite-Sillimanite', district: 'Bhandara', commodity: 'Kyanite', lat: 21.04, lon: 79.85, radiusKm: 22, tier: 'major', authority: 'IBM / GSI Sakoli Belt' },
  { id: 'cr_pauni', name: 'Pauni–Taka Chromite Belt', district: 'Bhandara', commodity: 'Chromite', lat: 20.79, lon: 79.64, radiusKm: 18, tier: 'major', authority: 'DGM Maharashtra / GSI' },
  { id: 'cu_thanewasna', name: 'Thanewasna–Pular Copper-Gold', district: 'Chandrapur', commodity: 'Copper', lat: 19.86, lon: 79.74, radiusKm: 18, tier: 'moderate', authority: 'GSI Sakoli Fold Belt' },

  // Limestone & Dolomite Belts (Chandrapur, Yavatmal, Nanded, Nagpur)
  { id: 'ls_rajura', name: 'Rajura–Awarpur Limestone Belt', district: 'Chandrapur', commodity: 'Limestone', lat: 19.78, lon: 79.16, radiusKm: 26, tier: 'major', authority: 'DGM Maharashtra / IBM' },
  { id: 'ls_mukutban', name: 'Mukutban–Sindola Limestone & Dolomite', district: 'Yavatmal', commodity: 'Limestone', lat: 19.88, lon: 78.82, radiusKm: 25, tier: 'major', authority: 'DGM Maharashtra / IBM' },
  { id: 'ls_kinwat', name: 'Kinwat Penganga Limestone', district: 'Nanded', commodity: 'Limestone', lat: 19.62, lon: 78.20, radiusKm: 20, tier: 'moderate', authority: 'DGM Maharashtra' },
  { id: 'dol_nagpur', name: 'Mansar–Deolapar Dolomite Belt', district: 'Nagpur', commodity: 'Dolomite', lat: 21.58, lon: 79.35, radiusKm: 18, tier: 'moderate', authority: 'IBM / GSI' },

  // Konkan & Western Ghats Bauxite Plateaus (Raigad, Ratnagiri, Kolhapur, Satara, Sindhudurg)
  { id: 'bx_shrivardhan', name: 'Shrivardhan–Murud Bauxite Plateau', district: 'Raigad', commodity: 'Bauxite', lat: 18.14, lon: 73.05, radiusKm: 22, tier: 'major', authority: 'DGM Maharashtra / IBM' },
  { id: 'bx_roha', name: 'Roha–Pen Lateritic Bauxite', district: 'Raigad', commodity: 'Bauxite', lat: 18.44, lon: 73.12, radiusKm: 18, tier: 'moderate', authority: 'DGM Maharashtra' },
  { id: 'bx_dapoli', name: 'Dapoli–Mandangad Bauxite Plateau', district: 'Ratnagiri', commodity: 'Bauxite', lat: 17.82, lon: 73.22, radiusKm: 24, tier: 'major', authority: 'DGM Maharashtra / IBM' },
  { id: 'bx_guhagar', name: 'Guhagar–Anjarle Bauxite Belt', district: 'Ratnagiri', commodity: 'Bauxite', lat: 17.48, lon: 73.24, radiusKm: 20, tier: 'major', authority: 'DGM Maharashtra' },
  { id: 'bx_radhanagari', name: 'Radhanagari–Dhangarwadi Bauxite', district: 'Kolhapur', commodity: 'Bauxite', lat: 16.41, lon: 73.98, radiusKm: 26, tier: 'major', authority: 'DGM Maharashtra / IBM' },
  { id: 'bx_udgiri', name: 'Udgiri–Shahuwadi Bauxite Plateau', district: 'Kolhapur', commodity: 'Bauxite', lat: 17.06, lon: 73.84, radiusKm: 22, tier: 'major', authority: 'DGM Maharashtra / IBM' },
  { id: 'bx_patan', name: 'Patan–Koyna Plateau Bauxite', district: 'Satara', commodity: 'Bauxite', lat: 17.38, lon: 73.86, radiusKm: 20, tier: 'major', authority: 'DGM Maharashtra / IBM' },
  { id: 'bx_amboli', name: 'Amboli–Sawantwadi Laterite Bauxite', district: 'Sindhudurg', commodity: 'Bauxite', lat: 15.96, lon: 74.00, radiusKm: 18, tier: 'moderate', authority: 'DGM Maharashtra' },

  // Coastal Silica Sand & Ilmenite (Sindhudurg & Ratnagiri)
  { id: 'si_kankavli', name: 'Kankavli–Vaibhavwadi Silica Sand', district: 'Sindhudurg', commodity: 'Silica Sand', lat: 16.27, lon: 73.71, radiusKm: 22, tier: 'major', authority: 'DGM Maharashtra / IBM' },
  { id: 'si_rajapur', name: 'Rajapur–Jaigad Silica & Ilmenite Sands', district: 'Ratnagiri', commodity: 'Silica Sand', lat: 16.66, lon: 73.45, radiusKm: 20, tier: 'major', authority: 'IBM / GSI' },

  // Minor Deccan Zeolite occurrences (Nashik / Chhatrapati Sambhajinagar)
  { id: 'zeo_nashik', name: 'Nashik–Sinnar Deccan Zeolite Vugs', district: 'Nashik', commodity: 'Zeolite', lat: 19.92, lon: 73.92, radiusKm: 16, tier: 'moderate', authority: 'GSI Deccan Volcanics' },
];

/** Real Maharashtra Tiger Reserves, National Parks, and Wildlife Sanctuaries (FSI / MFD). */
export const MH_FOREST_RESERVES: readonly ForestReserveSite[] = [
  { id: 'fr_tadoba', name: 'Tadoba-Andhari Tiger Reserve', district: 'Chandrapur', kind: 'Tiger Reserve', lat: 20.23, lon: 79.36, radiusKm: 34 },
  { id: 'fr_melghat', name: 'Melghat Tiger Reserve', district: 'Amravati', kind: 'Tiger Reserve', lat: 21.40, lon: 77.19, radiusKm: 38 },
  { id: 'fr_pench', name: 'Pench Tiger Reserve', district: 'Nagpur', kind: 'Tiger Reserve', lat: 21.62, lon: 79.22, radiusKm: 26 },
  { id: 'fr_sahyadri', name: 'Sahyadri Tiger Reserve (Koyna–Chandoli)', district: 'Satara', kind: 'Tiger Reserve', lat: 17.42, lon: 73.73, radiusKm: 32 },
  { id: 'fr_nagzira', name: 'Navegaon-Nagzira Tiger Reserve', district: 'Gondia', kind: 'Tiger Reserve', lat: 21.14, lon: 80.06, radiusKm: 30 },
  { id: 'fr_bor', name: 'Bor Tiger Reserve', district: 'Wardha', kind: 'Tiger Reserve', lat: 20.94, lon: 78.69, radiusKm: 18 },
  { id: 'fr_sgnp', name: 'Sanjay Gandhi National Park', district: 'Mumbai Suburban', kind: 'National Park', lat: 19.22, lon: 72.91, radiusKm: 14 },
  { id: 'fr_bhimashankar', name: 'Bhimashankar Wildlife Sanctuary', district: 'Pune', kind: 'Wildlife Sanctuary', lat: 19.07, lon: 73.54, radiusKm: 18 },
  { id: 'fr_tamhini', name: 'Tamhini Ghat Reserve Forest', district: 'Pune', kind: 'Biosphere / Ghat Reserve', lat: 18.45, lon: 73.42, radiusKm: 16 },
  { id: 'fr_matheran', name: 'Matheran Eco-Sensitive Forest', district: 'Raigad', kind: 'Biosphere / Ghat Reserve', lat: 18.99, lon: 73.27, radiusKm: 12 },
  { id: 'fr_karnala', name: 'Karnala Bird Sanctuary', district: 'Raigad', kind: 'Wildlife Sanctuary', lat: 18.88, lon: 73.12, radiusKm: 10 },
  { id: 'fr_phansad', name: 'Phansad Wildlife Sanctuary', district: 'Raigad', kind: 'Wildlife Sanctuary', lat: 18.43, lon: 72.96, radiusKm: 12 },
  { id: 'fr_radhanagari', name: 'Radhanagari Wildlife Sanctuary', district: 'Kolhapur', kind: 'Wildlife Sanctuary', lat: 16.41, lon: 73.96, radiusKm: 20 },
  { id: 'fr_tipeshwar', name: 'Tipeshwar Wildlife Sanctuary', district: 'Yavatmal', kind: 'Wildlife Sanctuary', lat: 19.86, lon: 78.59, radiusKm: 18 },
  { id: 'fr_yawal', name: 'Yawal Wildlife Sanctuary', district: 'Jalgaon', kind: 'Wildlife Sanctuary', lat: 21.32, lon: 75.65, radiusKm: 18 },
  { id: 'fr_chaprala', name: 'Chaprala–Bhamragad Forests', district: 'Gadchiroli', kind: 'Wildlife Sanctuary', lat: 19.55, lon: 80.15, radiusKm: 42 },
];

/** Real Maharashtra Major Reservoirs & Dams (WRD Maharashtra / CWC). */
export const MH_WATER_BODIES: readonly WaterBodySite[] = [
  { id: 'wb_koyna', name: 'Koyna Reservoir (Shivsagar)', district: 'Satara', kind: 'Major Dam / Reservoir', lat: 17.41, lon: 73.75, radiusKm: 22 },
  { id: 'wb_jayakwadi', name: 'Jayakwadi Dam (Nath Sagar)', district: 'Chhatrapati Sambhajinagar', kind: 'Major Dam / Reservoir', lat: 19.49, lon: 75.37, radiusKm: 24 },
  { id: 'wb_ujjani', name: 'Ujjani Dam (Yashwant Sagar)', district: 'Solapur', kind: 'Major Dam / Reservoir', lat: 18.08, lon: 75.12, radiusKm: 22 },
  { id: 'wb_pawna', name: 'Pawna & Lonavala Lakes', district: 'Pune', kind: 'Major Dam / Reservoir', lat: 18.68, lon: 73.49, radiusKm: 14 },
  { id: 'wb_mulshi', name: 'Mulshi Dam Reservoir', district: 'Pune', kind: 'Major Dam / Reservoir', lat: 18.52, lon: 73.50, radiusKm: 14 },
  { id: 'wb_khadakwasla', name: 'Khadakwasla–Panshet Complex', district: 'Pune', kind: 'Major Dam / Reservoir', lat: 18.42, lon: 73.68, radiusKm: 14 },
  { id: 'wb_bhatsa', name: 'Bhatsa–Tansa–Vaitarna Reservoirs', district: 'Thane', kind: 'Major Dam / Reservoir', lat: 19.52, lon: 73.38, radiusKm: 18 },
  { id: 'wb_bhandardara', name: 'Bhandardara (Arthur Lake)', district: 'Ahilyanagar', kind: 'Major Dam / Reservoir', lat: 19.55, lon: 73.75, radiusKm: 14 },
  { id: 'wb_gangapur', name: 'Gangapur Dam (Godavari)', district: 'Nashik', kind: 'Major Dam / Reservoir', lat: 20.03, lon: 73.67, radiusKm: 14 },
  { id: 'wb_totladoh', name: 'Totladoh Dam (Pench)', district: 'Nagpur', kind: 'Major Dam / Reservoir', lat: 21.66, lon: 79.23, radiusKm: 16 },
  { id: 'wb_gosikhurd', name: 'Gosikhurd Dam (Wainganga)', district: 'Bhandara', kind: 'Major Dam / Reservoir', lat: 20.87, lon: 79.61, radiusKm: 18 },
  { id: 'wb_isapur', name: 'Isapur Dam (Penganga)', district: 'Yavatmal', kind: 'Major Dam / Reservoir', lat: 19.73, lon: 77.44, radiusKm: 16 },
];

/** Real Major Maharashtra River Polylines [lat, lon] for authentic Watershed rendering. */
export const MH_MAJOR_RIVERS: ReadonlyArray<{
  name: string;
  coords: ReadonlyArray<readonly [number, number]>;
}> = [
  {
    name: 'Godavari River',
    coords: [
      [19.93, 73.53], [20.00, 73.79], [19.86, 74.48], [19.49, 75.37],
      [19.22, 76.22], [19.15, 77.31], [18.92, 77.95], [18.74, 80.26],
    ],
  },
  {
    name: 'Bhima River',
    coords: [
      [19.07, 73.54], [18.73, 73.92], [18.58, 74.38], [18.08, 75.12],
      [17.68, 75.32], [17.42, 75.78], [17.22, 76.08],
    ],
  },
  {
    name: 'Krishna River',
    coords: [
      [17.92, 73.66], [17.68, 74.02], [17.28, 74.18], [16.85, 74.56], [16.68, 74.66],
    ],
  },
  {
    name: 'Tapi River',
    coords: [
      [21.29, 76.12], [21.08, 75.56], [21.22, 74.82], [21.44, 74.26], [21.35, 73.72],
    ],
  },
  {
    name: 'Wardha River',
    coords: [
      [21.42, 78.26], [20.75, 78.32], [20.14, 78.95], [19.85, 79.35], [19.56, 79.82],
    ],
  },
  {
    name: 'Wainganga River',
    coords: [
      [21.52, 79.96], [21.17, 79.65], [20.87, 79.61], [20.22, 79.96], [19.56, 79.82], [18.74, 80.26],
    ],
  },
];

/**
 * Real IMD 30-year normal annual rainfall (mm/yr) per Maharashtra district (all 36 districts).
 * Reflects Maharashtra's actual monsoon geography: Konkan (~2500-3500mm), Sahyadri Ghats (~1500-2200mm),
 * Marathwada/Solapur rain shadow (~580-780mm), and Eastern Vidarbha (~1250-1480mm).
 */
export const MH_DISTRICT_RAINFALL_MM: Record<string, number> = {
  mumbai_city: 2420,
  mumbai_suburban: 2580,
  thane: 2650,
  palghar: 2520,
  raigad: 3180,
  ratnagiri: 3420,
  sindhudurg: 3290,
  pune: 1180,
  satara: 1460,
  sangli: 640,
  solapur: 585,
  kolhapur: 1920,
  nashik: 1040,
  dhule: 660,
  nandurbar: 980,
  jalgaon: 740,
  ahilyanagar: 590,
  chhatrapati_sambhajinagar: 730,
  jalna: 720,
  beed: 685,
  latur: 810,
  dharashiv: 735,
  nanded: 960,
  parbhani: 850,
  hingoli: 910,
  amravati: 880,
  akola: 790,
  buldhana: 760,
  washim: 870,
  yavatmal: 990,
  nagpur: 1160,
  wardha: 1050,
  bhandara: 1340,
  gondia: 1420,
  chandrapur: 1310,
  gadchiroli: 1480,
};
