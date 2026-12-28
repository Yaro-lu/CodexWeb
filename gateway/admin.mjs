import http from 'node:http';
const [op='status',code='']=process.argv.slice(2);
http.request({socketPath:'/tmp/admin.sock',method:op==='status'?'GET':'POST',path:'/'+op+'/'+encodeURIComponent(code)},res=>{
  res.pipe(process.stdout);
  if(res.statusCode!==200)process.exitCode=1;
}).end();
