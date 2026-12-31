export const labs = ['OpenAI','Anthropic','Google DeepMind','xAI','DeepSeek','Qwen'] as const;
export type Source = {id:string,title:string,url:string,date:string};
export type Report = {month:string,version:string,summary:string,cutoff:string,cost:number,credits:number,hits:number,
 labs:{name:string,tldr:string,growth:string,hypothesis:string,sources:Source[],measurement?:{metric:string,protocol:string,before:number,after:number,sourceIds:string[]},rank?:number,
 forecasts:{question:string,deadline:string,criteria:string,votes:{model:string,p:number,reason:string}[]}[]}[],
 resolutions:{month:string,lab:string,question:string,outcome:'yes'|'no'|'unresolved',reason:string,url?:string,brier?:number}[]}
