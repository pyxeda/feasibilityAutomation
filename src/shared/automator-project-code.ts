// Encode the whole immutable key, not a truncated hash or a mutable run ID.
const digits='0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const imported=/^import-([a-f0-9]{64})$/;
export function automatorProjectCode(id:string){
 const hash=imported.exec(id);
 const hex=hash?.[1]??(uuid.test(id)?id.replace(/-/g,''):null);
 const data=hex?Uint8Array.from(hex.match(/../g)!,x=>parseInt(x,16)):new TextEncoder().encode(id);
 let carry=0,bits=0,result='';
 for(const byte of data){
  carry=(carry<<8)|byte;bits+=8;
  while(bits>=5){bits-=5;result+=digits[(carry>>bits)&31];}
  carry&=(1<<bits)-1;
 }
 if(bits)result+=digits[carry<<(5-bits)];
 return 'AUTO-'+(hash?'I':hex?'U':'X')+'-'+result;
}
export function projectIdFromAutomatorCode(value:string):string|null{
 const normalized=value.trim().toUpperCase();
 const parsed=/^AUTO-([UIX])-([0123456789ABCDEFGHJKMNPQRSTVWXYZ]+)$/.exec(normalized);
 if(!parsed)return null;
 const [,kind,encoded]=parsed;
 if((kind==='U'&&encoded.length!==26)||(kind==='I'&&encoded.length!==52)||encoded.length>142)return null;
 let carry=0,bits=0;const bytes:number[]=[];
 for(const char of encoded){
  carry=(carry<<5)|digits.indexOf(char);bits+=5;
  if(bits>=8){bits-=8;bytes.push((carry>>bits)&255);carry&=(1<<bits)-1;}
 }
 let id:string;
 if(kind==='X'){
  try{id=new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(bytes));}catch{return null;}
 }else{
  const hex=bytes.map(x=>x.toString(16).padStart(2,'0')).join('');
  id=kind==='I'?'import-'+hex:hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5');
 }
 return id&&automatorProjectCode(id)===normalized?id:null;
}
