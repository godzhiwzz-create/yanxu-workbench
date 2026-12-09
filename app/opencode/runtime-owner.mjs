// Node closes IPC on either normal shutdown or loss of the workbench process.
// Keep ownership of the native model host until it exits, including on Windows.
import {spawn} from 'node:child_process';

const native=spawn(process.argv[2],['serve','--hostname','127.0.0.1','--port','0'],{
 stdio:['ignore','inherit','inherit'],windowsHide:true
});
let stopping=false,finished=false,deadline;
function stop(){
 if(stopping||finished)return;
 stopping=true;
 native.kill();
 deadline=setTimeout(()=>native.kill('SIGKILL'),700);
}
function finish(code){
 finished=true;clearTimeout(deadline);
 process.exitCode=code??0;
 if(process.connected)process.disconnect();
}
native.once('error',()=>finish(1));
native.once('exit',finish);
process.once('disconnect',stop);
process.once('SIGTERM',stop);
process.once('SIGINT',stop);
if(!process.connected)stop();
