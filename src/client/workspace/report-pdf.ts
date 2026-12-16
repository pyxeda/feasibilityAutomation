import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

const maxBytes=5*1024*1024,maxPages=20,maxChars=16000;
export async function extractReportPdf(file:File):Promise<{text:string;limited:boolean}>{
 if(file.size===0||file.size>maxBytes)throw new Error('Choose a PDF of up to 5 MB.');
 const data=new Uint8Array(await file.arrayBuffer());
 if(new TextDecoder().decode(data.subarray(0,5))!=='%PDF-')throw new Error('The file is not a readable PDF.');
 const {GlobalWorkerOptions,getDocument}=await import('pdfjs-dist');
 GlobalWorkerOptions.workerSrc=workerUrl;
 const task=getDocument({data,useWasm:false,stopAtErrors:true,disableFontFace:true,useSystemFonts:false,maxImageSize:1000000});
 let timeout:ReturnType<typeof setTimeout>|undefined;
 const read=async()=>{
  const doc=await task.promise;
  let text='';
  for(let n=1;n<=Math.min(doc.numPages,maxPages)&&text.length<maxChars;n++){
   const page=await doc.getPage(n);
   const stream=page.streamTextContent().getReader();
   while(text.length<maxChars){
    const {done,value}=await stream.read();if(done)break;
    for(const item of value.items)if('str' in item){
     text+=item.str.slice(0,maxChars-text.length)+(item.hasEOL?'\n':' ');
     if(text.length>=maxChars)break;
    }
   }
   await stream.cancel().catch(()=>{});
   text+='\n\n';page.cleanup();
  }
  if(!text.trim())throw new Error('No selectable text found. Paste an excerpt from an OCR copy.');
  return {text:text.trim().slice(0,maxChars),limited:doc.numPages>maxPages||text.length>=maxChars};
 };
 try{return await Promise.race([read(),new Promise<never>((_,reject)=>{timeout=setTimeout(()=>reject(new Error('Reading the PDF took too long. Paste a shorter excerpt instead.')),10000);})]);}
 finally{clearTimeout(timeout);await task.destroy().catch(()=>{});}
}
