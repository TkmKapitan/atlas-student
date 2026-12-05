import { useState, type CSSProperties, type InputHTMLAttributes } from 'react';
import { Icon } from './icons.tsx';
import { t } from './i18n.ts';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'style'> & {
  /** Shown whatever the eye says: a passphrase ATLAS just made, to be written down. */
  readonly reveal?: boolean;
  readonly style?: CSSProperties;
};

/**
 * A password field with an eye beside it: pressed, what is being typed shows, so a password being
 * set is not set blind; pressed again, it hides. Hidden whenever the field is opened, and shown only
 * on purpose — never remembered between visits, and nothing about it leaves the field.
 */
export function PasswordInput({ reveal = false, style, className, autoComplete, ...rest }: Props) {
  const [shown, setShown] = useState(false);
  const visible = reveal || shown;
  return (
    <span className="password-input" style={style}>
      <input
        {...rest}
        className={className}
        type={visible ? 'text' : 'password'}
        // Typed in the open, it is still a password: no suggestions, no spelling, no form history.
        autoComplete={visible ? 'off' : autoComplete}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
      />
      {!reveal && (
        <button
          type="button"
          className="password-eye"
          aria-label={shown ? t('password.hide') : t('password.show')}
          title={shown ? t('password.hide') : t('password.show')}
          aria-pressed={shown}
          onClick={() => setShown((s) => !s)}
        >
          <Icon name={shown ? 'eyeOff' : 'eye'} size={16} />
        </button>
      )}
    </span>
  );
}
