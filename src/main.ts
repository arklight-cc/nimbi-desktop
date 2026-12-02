/**
 * nimbi-desktop, the Integrated edition: any body page (--body), any settings. The Live2D edition, with Live2D's
 * official SDK and one built-in model, is nimbi-desktop-live2d.
 */
import { runDesktop } from './app.ts';
import { parseOptions } from './options.ts';

runDesktop({ options: parseOptions });
