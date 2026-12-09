import MarkdownIt from 'markdown-it';
// Model output may come from untrusted papers. Keep HTML escaped and external images off.
const parser=new MarkdownIt({html:false,linkify:false,typographer:false}).disable('image');
export function answerElement(text,refs=[],onOpen,labelFor){
 const element=document.createElement('div');
 element.className='answer-text';
 element.innerHTML=parser.render(text);
 for(const link of element.querySelectorAll('a')){
  const url=new URL(link.href,location.href);
  if(!['http:','https:'].includes(url.protocol)){link.removeAttribute('href');continue;}
  link.target='_blank';link.rel='noopener noreferrer';
 }
 // Replace only references the host actually recorded. Leave code, links and
 // unknown bracketed text exactly as written by the author.
 const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
 const nodes=[];
 while(walker.nextNode())if(!walker.currentNode.parentElement.closest('a,pre,code'))nodes.push(walker.currentNode);
 for(const node of nodes){
  const value=node.nodeValue;
  const matches=[...value.matchAll(/\[([^\]\n]{1,512})\]/g)].filter(m=>refs.includes(m[1]));
  if(!matches.length)continue;
  const fragment=document.createDocumentFragment();let start=0;
  for(const match of matches){
   fragment.append(value.slice(start,match.index));
   const ref=match[1],number=refs.indexOf(ref)+1,btn=document.createElement('button');
   btn.type='button';btn.className='citation';btn.textContent=number;
   btn.title=labelFor(ref);btn.setAttribute('aria-label','引用 '+number+' · '+btn.title);btn.setAttribute('aria-haspopup','dialog');
   btn.onclick=()=>onOpen(ref,btn);fragment.append(btn);start=match.index+match[0].length;
  }
  fragment.append(value.slice(start));node.replaceWith(fragment);
 }
 for(const table of element.querySelectorAll('table')){
  const wrap=document.createElement('div');wrap.className='answer-table';table.replaceWith(wrap);wrap.append(table);
 }
 return element;
}
