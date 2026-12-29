// The rules of POST /api/auth/register, checked before sending. The server counts a password in UTF-8 bytes.
export const passwordLength = { min: 12, max: 72 };
const bytes = text => new TextEncoder().encode(text).length;
export const longEnough = password => bytes(password) >= passwordLength.min;

const checks = {
  fullName(value) {
    const name = value.trim();
    return !name ? 'Enter your full name.' : [...name].length > 160 ? 'Use up to 160 characters.' : '';
  },
  email(value, { register }) {
    const email = value.trim();
    if (!email) return 'Enter your email address.';
    if (email.length > 254) return 'Use up to 254 characters.';
    return (register ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/ : /^[^\s@]+@[^\s@]+$/).test(email) ? '' : 'Enter an address like name@example.com.';
  },
  password(value, { register }) {
    if (!value) return register ? 'Choose a password.' : 'Enter your password.';
    if (!register) return '';
    if (!longEnough(value)) return 'Use a password of at least 12 characters.';
    return bytes(value) > passwordLength.max ? 'That password is too long. Use up to 72 characters, or fewer if they are not English letters.' : '';
  },
  passwordConfirmation(value, { values }) {
    return !value ? 'Repeat your password.' : value !== values.password ? 'Passwords do not match.' : '';
  },
};
export const registerFields = ['fullName', 'email', 'password', 'passwordConfirmation'];
export const loginFields = ['email', 'password'];
export const checkField = (name, values, register) => checks[name](values[name] ?? '', { register, values });
export function checkCredentials(values, register) {
  return Object.fromEntries((register ? registerFields : loginFields).map(name => [name, checkField(name, values, register)]).filter(([, message]) => message));
}

const common = /password|passw0rd|qwerty|letmein|welcome|iloveyou|matjari|123456|abcdef/i;
// Advice only: the length is the one rule. 0 too short, 1 easy to guess, 2 good, 3 strong.
export function passwordStrength(password, { fullName = '', email = '' } = {}) {
  if (!longEnough(password)) return 0;
  const lower = password.toLowerCase(), characters = [...lower], distinct = new Set(characters).size;
  const steps = characters.filter((char, i) => i && Math.abs(char.codePointAt(0) - characters[i - 1].codePointAt(0)) <= 1).length;
  const personal = [...fullName.toLowerCase().split(/\s+/), email.toLowerCase().split('@')[0]].some(part => part.length > 3 && lower.includes(part));
  if (distinct < 6 || steps > characters.length / 2 || common.test(password) || personal) return 1;
  const kinds = [/\p{Ll}/u, /\p{Lu}/u, /\p{N}/u, /[^\p{L}\p{N}]/u].filter(kind => kind.test(password)).length;
  return characters.length >= 20 || (characters.length >= 15 && kinds >= 3) ? 3 : 2;
}
export const strengthLabels = ['Too short', 'Easy to guess', 'Good', 'Strong'];

// What to tell the person when the server refuses. The API's own wording is kept where it already helps.
export function authFailure(error, register) {
  if (error?.status === 401) return { message: 'That email and password do not match. Check both and try again.' };
  if (error?.status === 409 && register) return { field: 'email', message: 'An account with this email already exists.' };
  if (error?.status === 400 && !register) return { message: 'Check your email and password, then try again.' };
  if (error?.status >= 500) return { message: 'Matjari cannot do this right now. Please try again in a moment.' };
  if (error?.status) return { message: error.message };
  return { message: 'Matjari could not be reached. Check your connection and try again.' };
}
