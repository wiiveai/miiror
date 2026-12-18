import { EXPECTED, MAX_JSON_MB, type MetaFailCode } from './parse';

// The words for section 08 path 1. Menu names are Meta's own, as shown in Accounts Center.
// When Meta renames a menu, this is the one file to change.

export const FILE_TITLE = 'Your activity off Meta technologies';

export const GUIDE_TITLE = 'How to download it';
export const GUIDE: string[] = [
  'In Facebook or Instagram, open <b>Settings</b>, then <b>Accounts Center</b>.',
  'Pick <b>Your information and permissions</b>, then <b>Export your information</b>.',
  'Press <b>Create export</b>, pick your profile, then <b>Export to device</b>.',
  'Under <b>Customize information</b>, press <b>Clear all</b>, then tick only <b>Apps and websites off of Facebook</b>.',
  'Set <b>Date range</b> to <b>All time</b> and <b>Format</b> to <b>JSON</b>.',
  'Press <b>Start export</b>. Meta tells you when it\'s ready.',
  'Back in <b>Export your information</b>, press <b>Download</b>. Drop that zip here.',
];
export const GUIDE_NOTE = `The file we read is ${EXPECTED}, inside the folder apps_and_websites_off_of_facebook. You can drop the zip or that file.`;

/** How long the page waits for the worker before it stops it. */
export const READ_SECONDS = 30;

const WANT = `We expected the zip Meta gave you, or ${EXPECTED} from inside it.`;
const STAYED = 'It never left your machine.';

export const FAILS: Record<MetaFailCode, string> = {
  'not-export': `That isn't a Meta export. ${WANT} ${STAYED}`,
  'wrong-json': `That's JSON, but it isn't “${FILE_TITLE}”. We expected ${EXPECTED}, or the zip Meta gave you. ${STAYED}`,
  'bad-json': `That file is damaged: the JSON stops or breaks partway. We expected a whole ${EXPECTED}. Try downloading it again. ${STAYED}`,
  'bad-zip': `We can't open that zip. It's damaged or the download stopped early. ${WANT} Try downloading it again. ${STAYED}`,
  'no-entry': `That zip has no ${EXPECTED} in it. If Meta gave you more than 1 zip, try the others. If not, export again and tick “Apps and websites off of Facebook”. ${STAYED}`,
  'html-export': `That's the HTML version of the export. We expected the JSON one, with ${EXPECTED} inside. Export again with Format set to JSON. ${STAYED}`,
  'too-big': `That file is too big to read here. We expected ${EXPECTED} at under ${MAX_JSON_MB} MB, or the zip Meta gave you with that file inside. We stopped reading. ${STAYED}`,
  'too-slow': `That file took over ${READ_SECONDS} seconds to read, so we stopped. We expected ${EXPECTED}, or the zip Meta gave you. Try the JSON file on its own. ${STAYED}`,
  'no-unzip': `This browser can't unzip files on its own. Unzip the export yourself and drop ${EXPECTED} here. ${STAYED}`,
};
export const WORKER_FAIL = `We couldn't read that here. ${WANT} ${STAYED}`;
