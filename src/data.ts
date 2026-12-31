import type { Report } from '../contract';
export const base = import.meta.env.BASE_URL;
export const repo = 'https://github.com/rjpruitt16/singularity-bench';
export const reports = Object.values(import.meta.glob<Report>('../editions/*/report.json', {eager:true,import:'default'})).sort((a,b)=>b.month.localeCompare(a.month));
export const monthName = (month:string)=>new Date(month+'-01T00:00:00Z').toLocaleDateString('en-US',{month:'long',year:'numeric',timeZone:'UTC'});
export const safeURL = (url:string)=>/^https?:\/\//i.test(url) ? url : undefined;
export const specs = Object.entries(import.meta.glob<{Content:any}>('../specs/*.md',{eager:true})).map(([path,{Content}])=>({version:path.split('/').pop()!.slice(0,-3),Content})).sort((a,b)=>b.version.localeCompare(a.version,'en',{numeric:true}));
export const current = specs[0]?.version ?? '1.0.0';
export const labIcons:Record<string,string> = {'OpenAI':'openai','Anthropic':'anthropic','Google DeepMind':'deepmind','xAI':'xai','DeepSeek':'deepseek','Qwen':'qwen'};
