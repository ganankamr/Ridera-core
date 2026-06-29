// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * @title CallerIncentive
 * @notice Shared abstract for contracts that reward external callers with tokens
 *         for triggering permissionless state transitions (e.g. cycle processing).
 */
abstract contract CallerIncentive is Ownable {
    IERC20 public rewardToken;
    uint256 public callerReward;

    event CallerRewarded(address indexed caller, uint256 reward);

    constructor(address _rewardToken, uint256 _callerReward) {
        rewardToken = IERC20(_rewardToken);
        callerReward = _callerReward;
    }

    /**
     * @dev Pay the caller their incentive. Call at the end of a permissionless action.
     */
    function _rewardCaller(address caller) internal {
        if (callerReward > 0) {
            rewardToken.transfer(caller, callerReward);
            emit CallerRewarded(caller, callerReward);
        }
    }

    function setCallerReward(uint256 _callerReward) external onlyOwner {
        callerReward = _callerReward;
    }

    function setRewardToken(address _rewardToken) external onlyOwner {
        rewardToken = IERC20(_rewardToken);
    }
}
