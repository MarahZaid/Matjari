import { useRef, useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { Check, CircleAlert, Eye, EyeOff, LoaderCircle, LockKeyhole, Mail, UserRound } from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from './context';
import { safeDestination } from './model';
import { authFailure, checkCredentials, checkField, longEnough, passwordStrength, strengthLabels } from './credentials.js';
import AuthLayout from './AuthLayout.jsx';

function Field({ name, label, icon: Icon, error, hint, revealLabel, type = 'text', ...input }) {
  const [visible, setVisible] = useState(false);
  const id = `auth-${name}`, notes = [error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(' ');
  return <div className={`auth-field ${error ? 'invalid' : ''}`}>
    <label htmlFor={id}>{label}</label>
    <div className="auth-input">
      <Icon size={19} aria-hidden="true" />
      <input id={id} name={name} type={visible ? 'text' : type} required aria-invalid={error ? true : undefined} aria-describedby={notes || undefined} {...input} />
      {revealLabel && <button type="button" aria-label={`${visible ? 'Hide' : 'Show'} ${revealLabel}`} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={19} /> : <Eye size={19} />}</button>}
    </div>
    {error && <p className="auth-field-error" id={`${id}-error`}><CircleAlert size={15} aria-hidden="true" /><span>{error}</span></p>}
    {hint && <div id={`${id}-hint`} className="auth-hint">{hint}</div>}
  </div>;
}

// The length is the server's rule. The strength beside it is only advice and never blocks the form.
function PasswordHint({ values }) {
  const password = values.password || '', met = longEnough(password), strength = passwordStrength(password, values);
  return <>
    <span className="strength" data-level={password ? strength : 'none'} aria-hidden="true"><i /><i /><i /></span>
    <span className={met ? 'met' : ''}>{met && <Check size={15} aria-hidden="true" />}At least 12 characters{met && <span className="sr-only">, done</span>}</span>
    {met && <span className="strength-label">{strengthLabels[strength]}</span>}
  </>;
}

export default function ApiLogin({ register = false }) {
  const { signIn } = useAuth(), navigate = useNavigate(), location = useLocation();
  const [values, setValues] = useState(() => ({ email: (!register && location.state?.email) || '' }));
  const [errors, setErrors] = useState({}), [failure, setFailure] = useState(null), [pending, setPending] = useState(false);
  const form = useRef(null), sending = useRef(false);
  const read = () => Object.fromEntries(new FormData(form.current));

  // A mistake is pointed out when leaving a field, and the message goes away as soon as it is corrected.
  function changed(event) {
    const { name } = event.target, next = read();
    setValues(next);
    setErrors(current => {
      const updated = { ...current };
      for (const field of name === 'password' ? ['password', 'passwordConfirmation'] : [name]) if (updated[field]) updated[field] = checkField(field, next, register);
      return updated;
    });
  }
  function left(event) {
    const { name, value } = event.target;
    if (name && value) setErrors(current => ({ ...current, [name]: checkField(name, read(), register) }));
  }
  const focus = name => form.current?.elements[name]?.focus();

  async function submit(event) {
    event.preventDefault();
    if (sending.current) return;
    const entered = read(), problems = checkCredentials(entered, register), names = Object.keys(problems);
    setErrors(problems);
    if (names.length) { setFailure({ hidden: true, message: `${names.length === 1 ? 'One field needs' : `${names.length} fields need`} your attention. ${problems[names[0]]}` }); focus(names[0]); return; }
    sending.current = true;
    setFailure(null);
    setPending(true);
    try {
      if (register) { await api.register(entered); navigate(`/login${location.search}`, { replace: true, state: { registered: true, email: entered.email } }); return; }
      const { user, memberships } = await signIn(entered);
      const role = user.platformRole === 'platform_admin' ? 'admin' : memberships.some(m => m.status === 'active') ? 'seller' : 'customer';
      navigate(safeDestination(new URLSearchParams(location.search).get('next'), role), { replace: true });
    } catch (error) {
      const { field, message } = authFailure(error, register);
      setFailure({ message, taken: Boolean(field) });
      if (field) { setErrors({ [field]: message }); focus(field); }
    } finally { sending.current = false; setPending(false); }
  }

  const other = `${register ? '/login' : '/register'}${location.search}`;
  const matching = register && values.passwordConfirmation && values.passwordConfirmation === values.password;
  return <AuthLayout view={register ? 'register' : 'login'} headline={register ? 'Many stores, one cart.' : 'Every store, one account.'}
    text={register ? 'Buy from independent stores in a single checkout, and follow every order in one place.' : 'Your cart, your orders and your addresses are where you left them.'}>
    <h1>{register ? 'Create your account' : 'Sign in to Matjari'}</h1>
    <p className="auth-subtitle">{register ? 'You can shop as soon as you sign in.' : 'Shoppers, sellers and administrators all sign in here.'}</p>
    {location.state?.registered && !register && <div role="status" className="auth-success"><Check size={18} aria-hidden="true" />Your account is ready. Sign in to continue.</div>}
    {new URLSearchParams(location.search).has('next') && !location.state?.registered && !register && <div role="status" className="notice">Sign in to continue.</div>}
    <form className="auth-form" ref={form} onSubmit={submit} onChange={changed} onBlur={left} aria-busy={pending} noValidate>
      {register && <Field name="fullName" label="Full name" icon={UserRound} autoComplete="name" placeholder="Your full name" error={errors.fullName} />}
      <Field name="email" type="email" label="Email address" icon={Mail} autoComplete={register ? 'email' : 'username'} autoCapitalize="none" spellCheck={false} placeholder="you@example.com" defaultValue={values.email} error={errors.email} />
      <Field name="password" type="password" label="Password" icon={LockKeyhole} revealLabel="password" autoComplete={register ? 'new-password' : 'current-password'} placeholder={register ? 'Create a password' : 'Enter your password'}
        passwordrules={register ? 'minlength: 12; maxlength: 72;' : undefined} error={errors.password} hint={register && <PasswordHint values={values} />} />
      {register && <Field name="passwordConfirmation" type="password" label="Confirm password" icon={LockKeyhole} revealLabel="password confirmation" autoComplete="new-password" placeholder="Repeat your password" error={errors.passwordConfirmation}
        hint={matching && <span className="met"><Check size={15} aria-hidden="true" />Passwords match</span>} />}
      {failure && <p role="alert" className={failure.hidden ? 'sr-only' : 'auth-error'}>{failure.message}{failure.taken && <> <Link to={other}>Sign in instead</Link></>}</p>}
      <button className="button auth-submit" disabled={pending}>{pending ? <><LoaderCircle className="spin" size={19} aria-hidden="true" />{register ? 'Creating account…' : 'Signing in…'}</> : register ? 'Create account' : 'Sign in'}</button>
    </form>
    <p className="auth-switch">{register ? 'Already have an account?' : 'New to Matjari?'} <Link to={other}>{register ? 'Sign in' : 'Create an account'}</Link></p>
  </AuthLayout>;
}
