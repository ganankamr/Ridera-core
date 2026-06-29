// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title CycleTracker
 * @notice Shared abstract for contracts that process sequential cycles.
 *         Provides the last-processed counter, next-cycle derivation, and
 *         a pending-count helper.
 */
abstract contract CycleTracker {
    uint256 public lastProcessedCycle;

    /**
     * @dev Returns the total number of cycles available upstream (override per contract).
     */
    function _upstreamLastCycle() internal view virtual returns (uint256);

    /**
     * @notice Number of cycles waiting to be processed.
     */
    function getPendingCyclesCount() external view returns (uint256) {
        uint256 upstreamLast = _upstreamLastCycle();
        if (upstreamLast <= lastProcessedCycle) return 0;
        return upstreamLast - lastProcessedCycle;
    }

    /**
     * @dev Advance the cycle counter. Returns the cycle ID just processed.
     */
    function _advanceCycle() internal returns (uint256 cycleId) {
        cycleId = lastProcessedCycle + 1;
        lastProcessedCycle = cycleId;
    }
}
