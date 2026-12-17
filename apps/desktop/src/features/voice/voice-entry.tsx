import { useContext } from 'react';
import { VoiceEntry } from './voice-context';
import { Phone, PhoneCall } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '../../components/icon-button';

export function PhoneButton() {
  const entry = useContext(VoiceEntry);
  const { t } = useTranslation('voice');
  if (!entry) return null;
  return (
    <IconButton
      variant="glass-ghost"
      className="header-button"
      label={t(entry.active ? 'call.back' : 'call.start')}
      onClick={entry.phone}
      aria-pressed={entry.active}
      tooltipDismissOnClick
    >
      {entry.active ? <PhoneCall /> : <Phone />}
    </IconButton>
  );
}
