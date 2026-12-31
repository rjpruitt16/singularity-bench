/**
 * Tests that can be ranked. Each is run by one outside evaluator under one setup, so two labs' scores are
 * comparable. A score counts only if it is on the evaluator's own site and the page names the setup.
 */
export type Suite = {id: string, metric: string, protocol: string, host: string, search: string, page: RegExp[]};

export const suites: Suite[] = [
  {id: 'arc-agi-2', metric: 'ARC-AGI-2 score (%)', protocol: 'ARC Prize, semi-private set', host: 'arcprize.org', search: 'ARC-AGI-2', page: [/ARC-AGI-2/i, /semi-?private/i]},
  {id: 'frontiermath-1-3', metric: 'FrontierMath Tiers 1-3 accuracy (%)', protocol: 'Epoch AI, FrontierMath Tiers 1-3', host: 'epoch.ai', search: 'FrontierMath', page: [/FrontierMath/i, /tiers?\s*1\s*[-–]\s*3/i]},
  {id: 'frontiermath-4', metric: 'FrontierMath Tier 4 accuracy (%)', protocol: 'Epoch AI, FrontierMath Tier 4', host: 'epoch.ai', search: 'FrontierMath Tier 4', page: [/FrontierMath/i, /tier\s*4/i]},
  {id: 'swe-bench-verified', metric: 'SWE-bench Verified resolved (%)', protocol: 'SWE-bench team, mini-SWE-agent setup', host: 'swebench.com', search: 'SWE-bench Verified', page: [/SWE-bench/i, /verified/i, /mini-SWE-agent/i]},
  {id: 'hle-aa', metric: "Humanity's Last Exam accuracy (%)", protocol: "Artificial Analysis, Humanity's Last Exam", host: 'artificialanalysis.ai', search: "Humanity's Last Exam", page: [/Humanity['’]s Last Exam/i]},
];
