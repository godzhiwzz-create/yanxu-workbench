export class WorkbenchError extends Error {
 constructor(code,message){super(message);this.code=code;}
}

export const validId=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(value);

export function requestSerial(serial=0){
 if(!Number.isSafeInteger(serial)||serial<0||serial>=Number.MAX_SAFE_INTEGER)
  throw new WorkbenchError('invalid_serial','项目版本须为非负安全整数。');
 return serial;
}
