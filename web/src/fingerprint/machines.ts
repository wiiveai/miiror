/**
 * The laptops the age guess is calibrated against.
 *
 * `year` is when the model first shipped. `score` is its single-core score on Geekbench 6, from the
 * public Geekbench Browser, rounded to the nearest 50. `gpu` is how the machine's graphics chip names
 * itself to a page, when that name is specific enough to date it.
 *
 * To add a machine: look up its year and score, add a row, run the tests. To tighten the guess, run
 * the page on a machine in this table and set ANCHOR in age.ts to what it measured.
 */
export interface Machine { name: string; chip: string; year: number; score: number; gpu?: RegExp }

export const MACHINES: readonly Machine[] = [
  { name: 'MacBook Pro 13 (late 2013)', chip: 'Core i5-4258U', year: 2013, score: 900, gpu: /Iris(?: Graphics)? 5100/ },
  { name: 'MacBook Air 13 (2015)', chip: 'Core i5-5250U', year: 2015, score: 800, gpu: /HD Graphics 6000/ },
  { name: 'ThinkPad X1 Carbon 4th gen', chip: 'Core i7-6600U', year: 2016, score: 1150, gpu: /HD Graphics 520/ },
  { name: 'MacBook Pro 13 (2017)', chip: 'Core i5-7360U', year: 2017, score: 1100, gpu: /Iris Plus Graphics 640/ },
  { name: 'ThinkPad T480', chip: 'Core i5-8250U', year: 2018, score: 1250, gpu: /UHD Graphics 620/ },
  { name: 'ThinkPad X1 Carbon 6th gen', chip: 'Core i7-8550U', year: 2018, score: 1350, gpu: /UHD Graphics 620/ },
  { name: 'Dell Latitude 7490', chip: 'Core i5-8350U', year: 2018, score: 1300, gpu: /UHD Graphics 620/ },
  { name: 'MacBook Pro 13 (2019)', chip: 'Core i5-8279U', year: 2019, score: 1250, gpu: /Iris Plus Graphics 655/ },
  { name: 'MacBook Air (M1)', chip: 'Apple M1', year: 2020, score: 2350, gpu: /Apple M1\b/ },
  { name: 'Dell XPS 13 9310', chip: 'Core i7-1165G7', year: 2020, score: 2000 },
  { name: 'Surface Laptop 4 13.5', chip: 'Ryzen 5 4680U', year: 2021, score: 1500 },
  { name: 'MacBook Air (M2)', chip: 'Apple M2', year: 2022, score: 2600, gpu: /Apple M2\b/ },
  { name: 'Dell XPS 13 Plus 9320', chip: 'Core i7-1260P', year: 2022, score: 2300 },
  { name: 'ThinkPad T14 Gen 3 AMD', chip: 'Ryzen 7 PRO 6850U', year: 2022, score: 1900, gpu: /Radeon(?:\(TM\))? 680M/ },
  { name: 'Framework Laptop 13 (AMD)', chip: 'Ryzen 7 7840U', year: 2023, score: 2500, gpu: /Radeon(?:\(TM\))? 780M/ },
  { name: 'HP Spectre x360 14 (2023)', chip: 'Core i7-1355U', year: 2023, score: 2500 },
  { name: 'MacBook Air (M3)', chip: 'Apple M3', year: 2024, score: 3100, gpu: /Apple M3\b/ },
  { name: 'MacBook Pro 14 (M4)', chip: 'Apple M4', year: 2024, score: 3800, gpu: /Apple M4\b/ },
];
