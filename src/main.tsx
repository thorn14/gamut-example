import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { applyToneMode, buildRegistry, processInput, wcag21 } from '@gamut-all/core';
import type { TokenInput, TokenRegistry } from '@gamut-all/core';
import tokenInput from '../tokens.json';
import './generated/tokens.css';
import App from './App';

type ContrastTarget = 'AA' | 'AAA';
type Registries = Record<ContrastTarget, Record<string, TokenRegistry>>;

function discoverToneModes(input: TokenInput): string[] {
  const modes = new Set<string>(['default']);
  for (const bg of Object.values(input.backgrounds)) {
    for (const mode of Object.keys(bg.tone ?? {})) {
      modes.add(mode);
    }
  }
  for (const semantic of Object.values(input.semantics)) {
    for (const mode of Object.keys(semantic.tone ?? {})) {
      modes.add(mode);
    }
  }
  return Array.from(modes);
}

function buildRegistryForProfile(wcagTarget: ContrastTarget, toneMode: string): TokenRegistry {
  const baseInput: TokenInput = tokenInput as TokenInput;
  const toneInput = applyToneMode(baseInput, toneMode);
  const input: TokenInput = {
    ...toneInput,
    config: {
      ...toneInput.config,
      wcagTarget,
      complianceEngine: 'wcag21',
    },
  };
  return buildRegistry(processInput(input), wcag21);
}

const toneModes = discoverToneModes(tokenInput as TokenInput);
const registries: Registries = { AA: {}, AAA: {} };
for (const toneMode of toneModes) {
  registries.AA[toneMode] = buildRegistryForProfile('AA', toneMode);
  registries.AAA[toneMode] = buildRegistryForProfile('AAA', toneMode);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App registries={registries} toneModes={toneModes} />
  </StrictMode>,
);
