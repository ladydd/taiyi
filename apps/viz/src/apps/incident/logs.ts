import { splitLogs } from '@taiyi/app-incident/check';
import { logInputs } from '@taiyi/app-incident/scenario';

/** The three logs exactly as the investigator and the hand get them, split the way the hand splits them. */
export const LINES = splitLogs(logInputs());
