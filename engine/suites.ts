/** Outside evaluators worth searching each month, with the test to search for. Their pages are evidence like any other. */
export const suites: {host: string, search: string, page: RegExp}[] = [
  {host: 'arcprize.org', search: 'ARC-AGI', page: /ARC-AGI/i},
  {host: 'epoch.ai', search: 'FrontierMath', page: /FrontierMath/i},
  {host: 'swebench.com', search: 'SWE-bench Verified', page: /SWE-bench/i},
  {host: 'artificialanalysis.ai', search: "Humanity's Last Exam", page: /Humanity['’]s Last Exam/i},
];
