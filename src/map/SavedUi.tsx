// The card's controls for a saved place (saved.ts): "been there" beside ♡ My list, and your tip under the actions.
// Track B fills these in; for now they render nothing.
import type { MapRestaurant } from './data';
import type { SavedStore } from './saved';
import type { You } from './you';
import './saved.css';

export interface SavedControlProps {
  r: MapRestaurant;
  saved: SavedStore;
  you: You;
}

export function BeenButton(_p: SavedControlProps) {
  return null;
}

export function TipInput(_p: SavedControlProps) {
  return null;
}
