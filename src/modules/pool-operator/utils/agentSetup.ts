/**
 * Commands that install the node monitor on a stake pool server.
 *
 * Pinned to a release and its checksum, because the agent runs as root there.
 * When moving to a new release, change both values together.
 */
const VERSION = 'v1.2.0';
const SHA256 = '8a88b5512f752d9d5eaa7bd6eb6610bbce6e64b5903ea87e8684b14c111db824';

const SCRIPT = 'gero-node-monitor-server.py';
const SOURCE = `https://raw.githubusercontent.com/Gero-Labs/gero-node-monitor/${VERSION}/${SCRIPT}`;

export const AGENT_SETUP = {
  download: `curl -fsSL ${SOURCE} -o ~/${SCRIPT}.new && echo "${SHA256}  $HOME/${SCRIPT}.new" | sha256sum -c && mv ~/${SCRIPT}.new ~/${SCRIPT}`,
  configure: `python3 ~/${SCRIPT} --config --tunnel`,
  start: `sudo -E python3 ~/${SCRIPT}`,
};
