const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("EnhancedStakingV2", function () {
  let staking, token, vault, registry;
  let owner, signer, user1, user2, treasury;

  const STAKE_AMOUNT = ethers.parseEther("100");
  const DAY = 86400;

  async function signCycle(signerWallet, cycleId, totalSRU, timestamp, merkleRoot) {
    const hash = ethers.solidityPackedKeccak256(
      ["uint256", "uint256", "uint256", "bytes32"],
      [cycleId, totalSRU, timestamp, merkleRoot]
    );
    return signerWallet.signMessage(ethers.getBytes(hash));
  }

  async function submitAndProcessCycle(cycleId, totalSRU) {
    const timestamp = 1700000000 + cycleId;
    const merkleRoot = ethers.keccak256(ethers.toUtf8Bytes(`root${cycleId}`));
    const sig = await signCycle(signer, cycleId, totalSRU, timestamp, merkleRoot);
    await registry.connect(user1).submitCycle(cycleId, totalSRU, timestamp, merkleRoot, sig);
    await vault.processNextCycle();
  }

  async function approveAndStake(user, amount, lockOptionId) {
    await token.connect(user).approve(await staking.getAddress(), amount);
    await staking.connect(user).stake(amount, lockOptionId);
  }

  beforeEach(async function () {
    [owner, signer, user1, user2, treasury] = await ethers.getSigners();

    const Token = await ethers.getContractFactory("RideraDailyMint");
    token = await Token.deploy();

    const Registry = await ethers.getContractFactory("ProofRegistryWithSigner");
    registry = await Registry.deploy(owner.address, signer.address, await token.getAddress());

    const Vault = await ethers.getContractFactory("YieldVault");
    vault = await Vault.deploy(owner.address, await token.getAddress(), await registry.getAddress());

    const Staking = await ethers.getContractFactory("EnhancedStakingV2");
    staking = await Staking.deploy(await token.getAddress(), owner.address);

    await staking.setYieldVault(await vault.getAddress());
    await staking.setTreasury(treasury.address);

    // Fund contracts
    await token.mint(await registry.getAddress(), ethers.parseEther("1000000"));
    await token.mint(await vault.getAddress(), ethers.parseEther("1000000"));
    await token.mint(await staking.getAddress(), ethers.parseEther("1000000"));

    // Give users tokens
    await token.mint(user1.address, ethers.parseEther("10000"));
    await token.mint(user2.address, ethers.parseEther("10000"));
  });

  describe("Deployment", function () {
    it("should set the correct staking token", async function () {
      expect(await staking.stakingToken()).to.equal(await token.getAddress());
    });

    it("should set the correct owner", async function () {
      expect(await staking.owner()).to.equal(owner.address);
    });

    it("should initialize with 5 lock options", async function () {
      const options = await staking.getLockOptions();
      expect(options.length).to.equal(5);
    });

    it("should set correct lock option parameters", async function () {
      const options = await staking.getLockOptions();
      // Flexible: 0 days, 1.0x boost, 0% fee
      expect(options[0].durationDays).to.equal(0);
      expect(options[0].boostBps).to.equal(10000);
      expect(options[0].earlyFeeBps).to.equal(0);

      // 1 Year: 365 days, 1.1x boost, 1.2% fee
      expect(options[4].durationDays).to.equal(365);
      expect(options[4].boostBps).to.equal(11000);
      expect(options[4].earlyFeeBps).to.equal(120);
    });

    it("should start with zero total staked", async function () {
      expect(await staking.totalStaked()).to.equal(0);
    });

    it("should set default min stake to 1 token", async function () {
      expect(await staking.minStakeAmount()).to.equal(ethers.parseEther("1"));
    });
  });

  describe("stake", function () {
    it("should accept a flexible stake (lockOption 0)", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 0);
      expect(await staking.totalStaked()).to.equal(STAKE_AMOUNT);
    });

    it("should create a deposit with correct fields", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 0);
      const deposits = await staking.getActiveDeposits(user1.address);
      expect(deposits.length).to.equal(1);
      expect(deposits[0].amount).to.equal(STAKE_AMOUNT);
      expect(deposits[0].lockOptionId).to.equal(0);
      expect(deposits[0].active).to.equal(true);
      expect(deposits[0].lockedUntil).to.equal(0); // flexible
    });

    it("should set correct lockedUntil for locked deposit", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 1); // 30 days
      const deposits = await staking.getActiveDeposits(user1.address);
      const blockTime = await time.latest();
      expect(deposits[0].lockedUntil).to.be.closeTo(
        BigInt(blockTime) + BigInt(30 * DAY),
        5n
      );
    });

    it("should add user to active stakers", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 0);
      expect(await staking.isActiveStaker(user1.address)).to.equal(true);
      expect(await staking.getActiveStakerCount()).to.equal(1);
    });

    it("should allow multiple deposits for same user", async function () {
      await token.connect(user1).approve(await staking.getAddress(), STAKE_AMOUNT * 3n);
      await staking.connect(user1).stake(STAKE_AMOUNT, 0);
      await staking.connect(user1).stake(STAKE_AMOUNT, 1);
      await staking.connect(user1).stake(STAKE_AMOUNT, 2);

      const deposits = await staking.getActiveDeposits(user1.address);
      expect(deposits.length).to.equal(3);
      expect(await staking.totalStaked()).to.equal(STAKE_AMOUNT * 3n);
    });

    it("should emit Staked event", async function () {
      await token.connect(user1).approve(await staking.getAddress(), STAKE_AMOUNT);
      await expect(staking.connect(user1).stake(STAKE_AMOUNT, 0))
        .to.emit(staking, "Staked");
    });

    it("should revert if below minimum stake", async function () {
      const small = ethers.parseEther("0.5");
      await token.connect(user1).approve(await staking.getAddress(), small);
      await expect(
        staking.connect(user1).stake(small, 0)
      ).to.be.revertedWith("Below minimum stake");
    });

    it("should revert for invalid lock option", async function () {
      await token.connect(user1).approve(await staking.getAddress(), STAKE_AMOUNT);
      await expect(
        staking.connect(user1).stake(STAKE_AMOUNT, 99)
      ).to.be.revertedWith("Invalid lock option");
    });

    it("should revert if max deposits reached", async function () {
      await staking.setMaxDepositsPerUser(2);
      await token.connect(user1).approve(await staking.getAddress(), STAKE_AMOUNT * 3n);
      await staking.connect(user1).stake(STAKE_AMOUNT, 0);
      await staking.connect(user1).stake(STAKE_AMOUNT, 0);
      await expect(
        staking.connect(user1).stake(STAKE_AMOUNT, 0)
      ).to.be.revertedWith("Max deposits reached");
    });

    it("should transfer tokens from user to contract", async function () {
      const balBefore = await token.balanceOf(user1.address);
      await approveAndStake(user1, STAKE_AMOUNT, 0);
      const balAfter = await token.balanceOf(user1.address);
      expect(balBefore - balAfter).to.equal(STAKE_AMOUNT);
    });
  });

  describe("unstake", function () {
    beforeEach(async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 0); // flexible
    });

    it("should allow unstaking a flexible deposit", async function () {
      const balBefore = await token.balanceOf(user1.address);
      await staking.connect(user1).unstake(0);
      const balAfter = await token.balanceOf(user1.address);
      expect(balAfter - balBefore).to.equal(STAKE_AMOUNT);
    });

    it("should decrease totalStaked", async function () {
      await staking.connect(user1).unstake(0);
      expect(await staking.totalStaked()).to.equal(0);
    });

    it("should mark deposit as inactive", async function () {
      await staking.connect(user1).unstake(0);
      const deposits = await staking.getActiveDeposits(user1.address);
      expect(deposits.length).to.equal(0);
    });

    it("should remove user from active stakers if no active deposits", async function () {
      await staking.connect(user1).unstake(0);
      expect(await staking.isActiveStaker(user1.address)).to.equal(false);
    });

    it("should emit Unstaked event", async function () {
      await expect(staking.connect(user1).unstake(0)).to.emit(staking, "Unstaked");
    });

    it("should revert for locked deposit", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 1); // 30 days
      await expect(
        staking.connect(user1).unstake(1)
      ).to.be.revertedWith("Still locked - use earlyUnstake");
    });

    it("should allow unstake after lock expires", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 1); // 30 days
      await time.increase(30 * DAY);
      await staking.connect(user1).unstake(1);
      expect(await staking.totalStaked()).to.equal(STAKE_AMOUNT); // first deposit still active
    });

    it("should revert for invalid deposit index", async function () {
      await expect(staking.connect(user1).unstake(99)).to.be.revertedWith(
        "Invalid deposit index"
      );
    });

    it("should revert for already-unstaked deposit", async function () {
      await staking.connect(user1).unstake(0);
      await expect(staking.connect(user1).unstake(0)).to.be.revertedWith(
        "Deposit not active"
      );
    });
  });

  describe("unstakePartial", function () {
    beforeEach(async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 0);
    });

    it("should allow partial unstaking", async function () {
      const half = STAKE_AMOUNT / 2n;
      await staking.connect(user1).unstakePartial(0, half);
      expect(await staking.totalStaked()).to.equal(half);
    });

    it("should keep deposit active after partial unstake", async function () {
      const half = STAKE_AMOUNT / 2n;
      await staking.connect(user1).unstakePartial(0, half);
      const deposits = await staking.getActiveDeposits(user1.address);
      expect(deposits.length).to.equal(1);
      expect(deposits[0].amount).to.equal(half);
    });

    it("should mark inactive if fully unstaked via partial", async function () {
      await staking.connect(user1).unstakePartial(0, STAKE_AMOUNT);
      const deposits = await staking.getActiveDeposits(user1.address);
      expect(deposits.length).to.equal(0);
    });

    it("should revert for locked deposit", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 2); // 90 days
      await expect(
        staking.connect(user1).unstakePartial(1, STAKE_AMOUNT / 2n)
      ).to.be.revertedWith("Still locked");
    });

    it("should revert for zero amount", async function () {
      await expect(
        staking.connect(user1).unstakePartial(0, 0)
      ).to.be.revertedWith("Invalid amount");
    });

    it("should revert if amount exceeds deposit", async function () {
      await expect(
        staking.connect(user1).unstakePartial(0, STAKE_AMOUNT + 1n)
      ).to.be.revertedWith("Invalid amount");
    });
  });

  describe("earlyUnstake", function () {
    it("should deduct fee and send to treasury", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 1); // 30 days, 0.1% fee

      const treasuryBefore = await token.balanceOf(treasury.address);
      const userBefore = await token.balanceOf(user1.address);

      await staking.connect(user1).earlyUnstake(0);

      const treasuryAfter = await token.balanceOf(treasury.address);
      const userAfter = await token.balanceOf(user1.address);

      // 0.1% fee = 10 bps = 0.1 tokens from 100
      const expectedFee = (STAKE_AMOUNT * 10n) / 10000n;
      expect(treasuryAfter - treasuryBefore).to.equal(expectedFee);
      expect(userAfter - userBefore).to.equal(STAKE_AMOUNT - expectedFee);
    });

    it("should emit EarlyUnstaked event with fee", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 1);
      const expectedFee = (STAKE_AMOUNT * 10n) / 10000n;
      await expect(staking.connect(user1).earlyUnstake(0))
        .to.emit(staking, "EarlyUnstaked")
        .withArgs(user1.address, 1, STAKE_AMOUNT, expectedFee);
    });

    it("should revert if already unlocked", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 1); // 30 days
      await time.increase(30 * DAY);
      await expect(
        staking.connect(user1).earlyUnstake(0)
      ).to.be.revertedWith("Already unlocked - use normal unstake");
    });

    it("should revert for flexible deposit (no lock)", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 0);
      await expect(
        staking.connect(user1).earlyUnstake(0)
      ).to.be.revertedWith("Already unlocked - use normal unstake");
    });

    it("should apply correct fee for 1-year lock (1.2%)", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 4); // 365 days, 120 bps fee

      const treasuryBefore = await token.balanceOf(treasury.address);
      await staking.connect(user1).earlyUnstake(0);
      const treasuryAfter = await token.balanceOf(treasury.address);

      const expectedFee = (STAKE_AMOUNT * 120n) / 10000n;
      expect(treasuryAfter - treasuryBefore).to.equal(expectedFee);
    });
  });

  describe("unstakeAllFlexible", function () {
    it("should unstake all unlocked deposits at once", async function () {
      await token.connect(user1).approve(await staking.getAddress(), STAKE_AMOUNT * 3n);
      await staking.connect(user1).stake(STAKE_AMOUNT, 0);
      await staking.connect(user1).stake(STAKE_AMOUNT, 0);
      await staking.connect(user1).stake(STAKE_AMOUNT, 1); // locked

      const balBefore = await token.balanceOf(user1.address);
      await staking.connect(user1).unstakeAllFlexible();
      const balAfter = await token.balanceOf(user1.address);

      expect(balAfter - balBefore).to.equal(STAKE_AMOUNT * 2n);
      expect(await staking.totalStaked()).to.equal(STAKE_AMOUNT); // locked one
    });

    it("should revert if no unlocked deposits", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 1); // locked
      await expect(
        staking.connect(user1).unstakeAllFlexible()
      ).to.be.revertedWith("No unlocked deposits");
    });
  });

  describe("extendLock", function () {
    it("should extend lock from flexible to 30 days", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 0);
      await staking.connect(user1).extendLock(0, 1);

      const deposits = await staking.getActiveDeposits(user1.address);
      expect(deposits[0].lockOptionId).to.equal(1);
      expect(deposits[0].lockedUntil).to.be.gt(0);
    });

    it("should emit LockExtended event", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 0);
      await expect(staking.connect(user1).extendLock(0, 2))
        .to.emit(staking, "LockExtended");
    });

    it("should revert if new lock is not greater", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 2); // 90 days
      await expect(
        staking.connect(user1).extendLock(0, 1) // 30 days (less)
      ).to.be.revertedWith("Must increase lock duration");
    });

    it("should revert for same lock option", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 1);
      await expect(
        staking.connect(user1).extendLock(0, 1)
      ).to.be.revertedWith("Must increase lock duration");
    });

    it("should revert for inactive deposit", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 0);
      await staking.connect(user1).unstake(0);
      await expect(
        staking.connect(user1).extendLock(0, 1)
      ).to.be.revertedWith("Deposit not active");
    });
  });

  describe("View functions", function () {
    beforeEach(async function () {
      await token.connect(user1).approve(await staking.getAddress(), STAKE_AMOUNT * 3n);
      await staking.connect(user1).stake(STAKE_AMOUNT, 0); // flexible
      await staking.connect(user1).stake(STAKE_AMOUNT, 1); // 30-day locked
      await staking.connect(user1).stake(STAKE_AMOUNT, 4); // 1-year locked
    });

    it("getTotalStaked returns sum of all active deposits", async function () {
      expect(await staking.getTotalStaked(user1.address)).to.equal(STAKE_AMOUNT * 3n);
    });

    it("getFlexibleBalance returns only unlocked deposits", async function () {
      expect(await staking.getFlexibleBalance(user1.address)).to.equal(STAKE_AMOUNT);
    });

    it("getLockedBalance returns only locked deposits", async function () {
      expect(await staking.getLockedBalance(user1.address)).to.equal(STAKE_AMOUNT * 2n);
    });

    it("getUserBoostBps returns weighted average boost", async function () {
      const boost = await staking.getUserBoostBps(user1.address);
      // (100*10000 + 100*10200 + 100*11000) / 300 = 10400
      expect(boost).to.equal(10400n);
    });

    it("getUserBoostBps returns 10000 for user with no deposits", async function () {
      expect(await staking.getUserBoostBps(user2.address)).to.equal(10000);
    });

    it("calculateEarlyFee returns correct fee for locked deposit", async function () {
      const [fee, userReceives] = await staking.calculateEarlyFee(user1.address, 1);
      const expectedFee = (STAKE_AMOUNT * 10n) / 10000n; // 0.1%
      expect(fee).to.equal(expectedFee);
      expect(userReceives).to.equal(STAKE_AMOUNT - expectedFee);
    });

    it("calculateEarlyFee returns zero fee for unlocked deposit", async function () {
      const [fee, userReceives] = await staking.calculateEarlyFee(user1.address, 0);
      expect(fee).to.equal(0);
      expect(userReceives).to.equal(STAKE_AMOUNT);
    });

    it("getDepositInfo returns correct data", async function () {
      const info = await staking.getDepositInfo(user1.address, 0);
      expect(info.amount).to.equal(STAKE_AMOUNT);
      expect(info.active).to.equal(true);
      expect(info.isLocked).to.equal(false);
    });

    it("getActiveStakerCount tracks correctly", async function () {
      await approveAndStake(user2, STAKE_AMOUNT, 0);
      expect(await staking.getActiveStakerCount()).to.equal(2);

      await staking.connect(user2).unstake(0);
      expect(await staking.getActiveStakerCount()).to.equal(1);
    });

    it("canDistribute returns false when yieldVault has no processed cycles", async function () {
      const [canDist] = await staking.canDistribute();
      expect(canDist).to.equal(false);
    });

    it("getPendingCyclesCount returns 0 initially", async function () {
      expect(await staking.getPendingCyclesCount()).to.equal(0);
    });
  });

  describe("Reward distribution", function () {
    beforeEach(async function () {
      await approveAndStake(user1, ethers.parseEther("1000"), 0);
      await approveAndStake(user2, ethers.parseEther("500"), 0);
    });

    it("should distribute rewards proportionally", async function () {
      await submitAndProcessCycle(1, ethers.parseEther("100"));
      await staking.connect(owner).distributeRewards();

      const rewards1 = await staking.pendingRewards(user1.address);
      const rewards2 = await staking.pendingRewards(user2.address);

      // user1 has 2/3 of stake, user2 has 1/3
      // rewards1 should be ~2x rewards2
      expect(rewards1).to.be.gt(0);
      expect(rewards2).to.be.gt(0);
      // Allow rounding tolerance
      const ratio = (rewards1 * 1000n) / rewards2;
      expect(ratio).to.be.closeTo(2000n, 10n);
    });

    it("should update lastDistributedCycle", async function () {
      await submitAndProcessCycle(1, ethers.parseEther("100"));
      await staking.distributeRewards();
      expect(await staking.lastDistributedCycle()).to.equal(1);
    });

    it("should emit RewardsDistributed event", async function () {
      await submitAndProcessCycle(1, ethers.parseEther("100"));
      await expect(staking.distributeRewards())
        .to.emit(staking, "RewardsDistributed");
    });

    it("should pay caller reward", async function () {
      await submitAndProcessCycle(1, ethers.parseEther("100"));
      const balBefore = await token.balanceOf(owner.address);
      await staking.distributeRewards();
      const balAfter = await token.balanceOf(owner.address);
      expect(balAfter - balBefore).to.equal(ethers.parseEther("10"));
    });

    it("should revert if yieldVault not set", async function () {
      const Staking2 = await ethers.getContractFactory("EnhancedStakingV2");
      const staking2 = await Staking2.deploy(await token.getAddress(), owner.address);
      await expect(staking2.distributeRewards()).to.be.revertedWith(
        "YieldVault not set"
      );
    });

    it("should revert if cycle not processed by YieldVault", async function () {
      await expect(staking.distributeRewards()).to.be.revertedWith(
        "Cycle not processed by YieldVault"
      );
    });
  });

  describe("claimRewards", function () {
    it("should transfer pending rewards to user", async function () {
      await approveAndStake(user1, ethers.parseEther("1000"), 0);
      await submitAndProcessCycle(1, ethers.parseEther("100"));
      await staking.distributeRewards();

      const rewards = await staking.pendingRewards(user1.address);
      expect(rewards).to.be.gt(0);

      const balBefore = await token.balanceOf(user1.address);
      await staking.connect(user1).claimRewards();
      const balAfter = await token.balanceOf(user1.address);

      expect(balAfter - balBefore).to.equal(rewards);
      expect(await staking.pendingRewards(user1.address)).to.equal(0);
    });

    it("should emit RewardClaimed event", async function () {
      await approveAndStake(user1, ethers.parseEther("1000"), 0);
      await submitAndProcessCycle(1, ethers.parseEther("100"));
      await staking.distributeRewards();

      await expect(staking.connect(user1).claimRewards())
        .to.emit(staking, "RewardClaimed");
    });

    it("should revert if no rewards to claim", async function () {
      await expect(
        staking.connect(user1).claimRewards()
      ).to.be.revertedWith("No rewards to claim");
    });
  });

  describe("Admin functions", function () {
    it("should allow owner to set treasury", async function () {
      await staking.setTreasury(user2.address);
      expect(await staking.treasury()).to.equal(user2.address);
    });

    it("should revert setTreasury with zero address", async function () {
      await expect(
        staking.setTreasury(ethers.ZeroAddress)
      ).to.be.revertedWith("Invalid treasury");
    });

    it("should allow owner to set min stake amount", async function () {
      await staking.setMinStakeAmount(ethers.parseEther("10"));
      expect(await staking.minStakeAmount()).to.equal(ethers.parseEther("10"));
    });

    it("should allow owner to set max deposits per user", async function () {
      await staking.setMaxDepositsPerUser(10);
      expect(await staking.maxDepositsPerUser()).to.equal(10);
    });

    it("should allow owner to set caller reward", async function () {
      await staking.setCallerReward(ethers.parseEther("5"));
      expect(await staking.callerReward()).to.equal(ethers.parseEther("5"));
    });

    it("should allow owner to add lock option", async function () {
      await staking.addLockOption(730, 12000, 200);
      const options = await staking.getLockOptions();
      expect(options.length).to.equal(6);
      expect(options[5].durationDays).to.equal(730);
    });

    it("should allow owner to update lock option", async function () {
      await staking.updateLockOption(0, 7, 10100, 5, true);
      const options = await staking.getLockOptions();
      expect(options[0].durationDays).to.equal(7);
      expect(options[0].boostBps).to.equal(10100);
    });

    it("should allow emergency withdraw by owner", async function () {
      const stakingAddr = await staking.getAddress();
      const bal = await token.balanceOf(stakingAddr);
      await staking.emergencyWithdraw(await token.getAddress(), bal);
      expect(await token.balanceOf(stakingAddr)).to.equal(0);
    });

    it("should revert admin functions from non-owner", async function () {
      await expect(
        staking.connect(user1).setTreasury(user2.address)
      ).to.be.revertedWithCustomError(staking, "OwnableUnauthorizedAccount");

      await expect(
        staking.connect(user1).setMinStakeAmount(1)
      ).to.be.revertedWithCustomError(staking, "OwnableUnauthorizedAccount");

      await expect(
        staking.connect(user1).setMaxDepositsPerUser(1)
      ).to.be.revertedWithCustomError(staking, "OwnableUnauthorizedAccount");

      await expect(
        staking.connect(user1).addLockOption(1, 1, 1)
      ).to.be.revertedWithCustomError(staking, "OwnableUnauthorizedAccount");

      await expect(
        staking.connect(user1).emergencyWithdraw(await token.getAddress(), 1)
      ).to.be.revertedWithCustomError(staking, "OwnableUnauthorizedAccount");
    });
  });

  describe("Active staker tracking", function () {
    it("should correctly remove staker from middle of array", async function () {
      await approveAndStake(user1, STAKE_AMOUNT, 0);
      await approveAndStake(user2, STAKE_AMOUNT, 0);

      await staking.connect(user1).unstake(0);

      expect(await staking.isActiveStaker(user1.address)).to.equal(false);
      expect(await staking.isActiveStaker(user2.address)).to.equal(true);
      expect(await staking.getActiveStakerCount()).to.equal(1);
    });

    it("should keep staker active if they have remaining deposits", async function () {
      await token.connect(user1).approve(await staking.getAddress(), STAKE_AMOUNT * 2n);
      await staking.connect(user1).stake(STAKE_AMOUNT, 0);
      await staking.connect(user1).stake(STAKE_AMOUNT, 0);

      await staking.connect(user1).unstake(0);
      expect(await staking.isActiveStaker(user1.address)).to.equal(true);
      expect(await staking.getActiveStakerCount()).to.equal(1);
    });
  });
});
