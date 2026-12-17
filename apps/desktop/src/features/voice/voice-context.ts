import { createContext } from 'react';
export const VoiceEntry = createContext<{
  phone: () => void;
  active: boolean;
  ask: () => void;
} | null>(null);
