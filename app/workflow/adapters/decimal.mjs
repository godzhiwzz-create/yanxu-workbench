// Match decimal values across notation changes (e.g. +.2500 and 25e-2).
// Compare the source token to the number we would actually store and read back.
function canonical(text) {
  const [mantissa,exponent='0']=text.split(/[eE]/);
  const [whole,fraction='']=mantissa.replace(/^[+-]/,'').split('.');
  const digits=(whole+fraction).replace(/^0+/,'');
  if (!digits) return '0';
  let end=digits.length;
  while (digits[end-1]==='0') end--;
  return (mantissa.startsWith('-')?'-':'')+digits.slice(0,end)+'e'+(Number(exponent)-fraction.length+digits.length-end);
}

export function decimalNumber(text) {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return NaN;
  const value=Number(text);
  if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) return NaN;
  const stored=String(value);
  return text===stored || canonical(text)===canonical(stored) ? value : NaN;
}
