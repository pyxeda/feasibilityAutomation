export function importFailureReason(error:string|null|undefined){
 const text=error??'';
 if(/too many (files|images|parquet shards)|listing exceeds|row count|image limit/i.test(text))return 'files';
 if(/byte budget|file budget|extraction limit|extracted image|normalized dataset|parquet expansion/i.test(text))return 'bytes';
 if(/download time limit exceeded|fetch.*(?:time limit|timed out)/i.test(text))return 'time';
 return null;
}
