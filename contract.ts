export const labs = ['OpenAI','Anthropic','Google DeepMind','xAI','DeepSeek','Qwen'] as const;
export type Source = {id:string,title:string,url:string,date:string};
/** One lab on the outside index. Trend holds its best score at the end of each of the last 13 months. */
export type Standing = {lab:string,rank:number,gain:number,monthGain:number,before:{model:string,score:number},after:{model:string,score:number,low:number,high:number},trend:(number|null)[]};
export type Progress = {name:string,url:string,retrieved:string,from:string,to:string,labs:Standing[]};
export type Report = {month:string,version:string,summary:string,cutoff:string,cost:number,credits:number,hits:number,progress?:Progress,
 labs:{name:string,tldr:string,growth:string,hypothesis:string,sources:Source[],
 forecasts:{question:string,deadline:string,criteria:string,votes:{model:string,p:number,reason:string}[]}[]}[],
 resolutions:{month:string,lab:string,question:string,outcome:'yes'|'no'|'unresolved',reason:string,url?:string,brier?:number}[]}
