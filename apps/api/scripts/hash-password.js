import bcrypt from 'bcryptjs';
let password = '';
for await (const chunk of process.stdin) password += chunk;
password = password.replace(/\r?\n$/, '');
if (Buffer.byteLength(password, 'utf8') < 12 || Buffer.byteLength(password, 'utf8') > 72) {
  console.error('Password must be 12–72 UTF-8 bytes.');
  process.exit(1);
}
console.log(await bcrypt.hash(password, 12));
