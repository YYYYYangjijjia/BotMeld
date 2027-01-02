import { themes, type Colors, type Pack, type PaletteId } from './visual-format.ts';

// Editable swatches corresponding to palette.css. Translucent accent-soft
// swatches are flattened against paper. base preserves other native details.
function palette(accent: string, soft: string, paper: string, ground: string, user: string,
                 sidebar: string, panel: string, bot: string, text: string, secondary: string): Colors {
  return { accent, soft, paper, ground, user, sidebar, panel, bot, text, secondary };
}
const colors: Record<PaletteId, { light: Colors; dark: Colors }> = {
  mist: {
    light: palette('#1A62D6', '#EAF2FE', '#FFFFFF', '#F2F3F6', '#E7F0FE', '#F5F6F9', '#FFFFFF', '#F1F4F9', '#111622', '#5A6373'),
    dark: palette('#68A5FF', '#212D41', '#15181F', '#0C0E12', '#1B3154', '#101217', '#1B1F28', '#1D222D', '#F1F5FC', '#97A2B4'),
  },
  warm: {
    light: palette('#9C5A21', '#F7EAE0', '#FDFCFA', '#F1EDE6', '#EDE1D1', '#F6F2EB', '#FFFFFF', '#F3EEE6', '#1C1915', '#645C51'),
    dark: palette('#DDA04B', '#382C1C', '#191613', '#0F0D0B', '#492F20', '#14120F', '#211D19', '#25201C', '#F4EFE7', '#ACA295'),
  },
  astral: {
    light: palette('#4C57D4', '#EEF0FF', '#FFFFFF', '#F8F9FD', '#E7EBFE', '#F1F3FA', '#FFFFFF', '#F0F2FA', '#14172A', '#585F7A'),
    dark: palette('#8C96FF', '#262B49', '#131726', '#0A0C15', '#263060', '#0E111D', '#191E31', '#1C2238', '#EFF2FF', '#9AA3C2'),
  },
  graphite: {
    light: palette('#18181B', '#EDEDF0', '#FFFFFF', '#F2F2F3', '#ECECEF', '#F6F6F7', '#FFFFFF', '#F4F4F5', '#18181B', '#52525B'),
    dark: palette('#E4E4E7', '#333335', '#161618', '#0A0A0B', '#2B2B30', '#111113', '#1E1E21', '#1E1E21', '#F4F4F5', '#A1A1AA'),
  },
  rose: {
    light: palette('#B64970', '#FBEAF0', '#FFFCFD', '#F6EFF2', '#F6E4EC', '#F9F3F5', '#FFFFFF', '#F6EFF2', '#23151B', '#6B545E'),
    dark: palette('#E88CA9', '#3D2931', '#1D161A', '#110C0F', '#3E212E', '#171115', '#251D22', '#251D22', '#F7EEF2', '#B59FA9'),
  },
  wisteria: {
    light: palette('#7549C7', '#F1EBFE', '#FDFCFE', '#F3F0F8', '#EBE4FA', '#F7F4FB', '#FFFFFF', '#F3EFFA', '#1A1526', '#5E5573'),
    dark: palette('#BA95F8', '#322944', '#181422', '#0E0B14', '#2F234A', '#13101B', '#211C2E', '#211C2E', '#F3EFFF', '#A89EC0'),
  },
  yuzu: {
    light: palette('#5B8C00', '#EAEFE0', '#FDFCFE', '#F3F0F8', '#EBE2FC', '#F7F4FB', '#FFFFFF', '#F3EFFA', '#1A1329', '#5D5278'),
    dark: palette('#B8F046', '#31332C', '#191228', '#0E0916', '#321F58', '#140E20', '#221936', '#221936', '#F4F0FF', '#A89BC4'),
  },
  jade: {
    light: palette('#B87A14', '#F5ECDD', '#FDFCF8', '#F2F1EA', '#D9EFEC', '#F7F6F0', '#FFFFFF', '#EEF5F3', '#152222', '#516464'),
    dark: palette('#F2BE54', '#353627', '#111C1E', '#080E0F', '#133A3D', '#0C1517', '#172528', '#172528', '#EFF7F6', '#96B0B2'),
  },
  berry: {
    light: palette('#5C9400', '#E6E3D1', '#FCEEF6', '#F3D8E8', '#F5C4DF', '#F7E0ED', '#FEF4F9', '#FEF4F9', '#2A1020', '#6E455D'),
    dark: palette('#C6F24E', '#3D3726', '#23131E', '#130A10', '#581E43', '#1B0F17', '#2D1927', '#2D1927', '#FCF0F7', '#C79CB7'),
  },
  inkrose: {
    light: palette('#181115', '#E4D8DE', '#FBEEF4', '#F2D9E2', '#F3C6D6', '#F6E1EA', '#FDF3F7', '#FDF3F7', '#211118', '#6B4757'),
    dark: palette('#E284A8', '#36252D', '#151315', '#0A090A', '#3C1B2A', '#100E10', '#1E1B1D', '#1E1B1D', '#F5EFF2', '#AB9EA4'),
  },
};
export const builtinThemes: Pack[] = themes.map(([base, label]) => ({
  type: 'theme', id: 'pack-base-' + base as Pack['id'], format: 1, version: 1,
  label, base, target: base, ...colors[base],
}));
