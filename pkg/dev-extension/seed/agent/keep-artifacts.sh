#!/bin/sh
# Retired in step 21 of the data-model refactor, and kept only as a file that does nothing.
#
# This copied every live workspace's artifacts into /workspaces/.artifacts every fifteen minutes,
# beside two other keepers that each wrote a different `.set.json`. dev-api is the one keeper now:
# housekeeping.mjs's captureArtifacts keeps a tree's artifacts as the tree goes, whether a person
# deleted the workspace (removeTree) or the sweep found a tree whose workspace is gone, which also
# covers a workspace removed by deleting its Installation, the case this loop was written for.
#
# boot.sh still runs this file on its quarter-hourly loop, and boot.sh is not changed: what boot.sh
# runs is the agent pod's boot, and changing it rolls the pod and ends every conversation in it
# (agent.ts, agentBootVersion). The seed's ConfigMap updates /seed in place and the loop reads this
# file again on every turn, so emptying it here stops the copying at the loop's next turn, with no
# restart. The file and the loop go together the next time the boot has to change anyway.
exit 0
