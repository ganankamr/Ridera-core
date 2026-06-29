// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "../shared/CallerIncentive.sol";
import "../shared/CycleTracker.sol";

interface IProofRegistry {
    function cycles(uint256 cycleId) external view returns (
        uint256 cycleId_,
        uint256 totalSRU,
        uint256 timestamp,
        bytes32 merkleRoot
    );
    function lastCycleId() external view returns (uint256);
}

contract YieldVault is CallerIncentive, CycleTracker {
    IProofRegistry public proofRegistry;

    // Cycle APY data (stored for Staking contract to read)
    struct CycleAPY {
        uint256 cycleId;
        uint256 totalSRU;
        uint256 apyBps;          // APY in basis points (1300 = 13%)
        uint256 processedAt;
        address processedBy;
    }

    mapping(uint256 => CycleAPY) public cycleAPYs;

    event CycleProcessed(
        uint256 indexed cycleId,
        uint256 totalSRU,
        uint256 apyBps,
        address indexed processedBy
    );

    constructor(
        address initialOwner,
        address _rewardToken,
        address _proofRegistry
    ) Ownable(initialOwner) CallerIncentive(_rewardToken, 10 * 1e18) {
        proofRegistry = IProofRegistry(_proofRegistry);
    }

    /**
     * @notice Calculate APY based on total SRU
     * @dev Returns APY in basis points (1300 = 13%)
     */
    function calculateAPY(uint256 totalSRU) public pure returns (uint256) {
        if (totalSRU <= 500 * 1e18) return 1300;       // 13%
        if (totalSRU <= 1000 * 1e18) return 1200;      // 12%
        if (totalSRU <= 1300 * 1e18) return 1100;      // 11%
        if (totalSRU <= 1400 * 1e18) return 1000;      // 10%
        if (totalSRU <= 1500 * 1e18) return 900;       // 9%
        if (totalSRU <= 1600 * 1e18) return 800;       // 8%
        if (totalSRU <= 1700 * 1e18) return 700;       // 7%
        if (totalSRU <= 1800 * 1e18) return 600;       // 6%
        if (totalSRU <= 1900 * 1e18) return 500;       // 5%
        return 400;                                     // 4% (fixed for 1901+)
    }

    /**
     * @notice Process the next cycle - calculate and store APY
     * @dev Anyone can call - caller receives reward via CallerIncentive
     */
    function processNextCycle() external returns (uint256 cycleId, uint256 apyBps) {
        cycleId = lastProcessedCycle + 1;

        // Check if cycle exists in ProofRegistry
        uint256 registryLastCycle = proofRegistry.lastCycleId();
        require(cycleId <= registryLastCycle, "Cycle not yet in registry");

        // Get cycle data from registry
        (, uint256 totalSRU, uint256 timestamp,) = proofRegistry.cycles(cycleId);
        require(timestamp > 0, "Cycle not submitted to registry");

        // Calculate APY based on total SRU
        apyBps = calculateAPY(totalSRU);

        // Store APY data (Staking contract reads this)
        cycleAPYs[cycleId] = CycleAPY({
            cycleId: cycleId,
            totalSRU: totalSRU,
            apyBps: apyBps,
            processedAt: block.timestamp,
            processedBy: msg.sender
        });

        _advanceCycle();
        _rewardCaller(msg.sender);

        emit CycleProcessed(cycleId, totalSRU, apyBps, msg.sender);
    }

    /**
     * @notice Get APY for a specific cycle (called by Staking contract)
     */
    function getCycleAPY(uint256 cycleId) external view returns (uint256) {
        require(cycleAPYs[cycleId].processedAt > 0, "Cycle not processed");
        return cycleAPYs[cycleId].apyBps;
    }

    /**
     * @notice Check if cycle is processed
     */
    function isCycleProcessed(uint256 cycleId) external view returns (bool) {
        return cycleAPYs[cycleId].processedAt > 0;
    }

    // ============= INTERNAL OVERRIDES =============

    function _upstreamLastCycle() internal view override returns (uint256) {
        return proofRegistry.lastCycleId();
    }

    // ============= ADMIN =============

    function setProofRegistry(address _proofRegistry) external onlyOwner {
        proofRegistry = IProofRegistry(_proofRegistry);
    }
}
