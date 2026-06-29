const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("ProofRegistryWithSigner", function () {
  let registry, token;
  let owner, signer, user1, user2;

  async function signCycle(signerWallet, cycleId, totalSRU, timestamp, merkleRoot) {
    const hash = ethers.solidityPackedKeccak256(
      ["uint256", "uint256", "uint256", "bytes32"],
      [cycleId, totalSRU, timestamp, merkleRoot]
    );
    return signerWallet.signMessage(ethers.getBytes(hash));
  }

  beforeEach(async function () {
    [owner, signer, user1, user2] = await ethers.getSigners();

    const Token = await ethers.getContractFactory("RideraDailyMint");
    token = await Token.deploy();

    const Registry = await ethers.getContractFactory("ProofRegistryWithSigner");
    registry = await Registry.deploy(owner.address, signer.address, await token.getAddress());

    // Fund registry with reward tokens
    await token.mint(await registry.getAddress(), ethers.parseEther("10000"));
  });

  describe("Deployment", function () {
    it("should set the correct owner", async function () {
      expect(await registry.owner()).to.equal(owner.address);
    });

    it("should set the correct signer", async function () {
      expect(await registry.signer()).to.equal(signer.address);
    });

    it("should set the correct reward token", async function () {
      expect(await registry.rewardToken()).to.equal(await token.getAddress());
    });

    it("should set default reward amount to 10 tokens", async function () {
      expect(await registry.rewardAmount()).to.equal(ethers.parseEther("10"));
    });

    it("should start with lastCycleId = 0", async function () {
      expect(await registry.lastCycleId()).to.equal(0);
    });
  });

  describe("submitCycle", function () {
    const cycleId = 1;
    const totalSRU = ethers.parseEther("100");
    const timestamp = 1700000000;
    const merkleRoot = ethers.keccak256(ethers.toUtf8Bytes("root1"));

    it("should accept a valid submission", async function () {
      const sig = await signCycle(signer, cycleId, totalSRU, timestamp, merkleRoot);
      await registry.connect(user1).submitCycle(cycleId, totalSRU, timestamp, merkleRoot, sig);

      const cycle = await registry.cycles(cycleId);
      expect(cycle.cycleId).to.equal(cycleId);
      expect(cycle.totalSRU).to.equal(totalSRU);
      expect(cycle.timestamp).to.equal(timestamp);
      expect(cycle.merkleRoot).to.equal(merkleRoot);
    });

    it("should update lastCycleId", async function () {
      const sig = await signCycle(signer, cycleId, totalSRU, timestamp, merkleRoot);
      await registry.connect(user1).submitCycle(cycleId, totalSRU, timestamp, merkleRoot, sig);
      expect(await registry.lastCycleId()).to.equal(cycleId);
    });

    it("should reward the caller with tokens", async function () {
      const sig = await signCycle(signer, cycleId, totalSRU, timestamp, merkleRoot);
      const balBefore = await token.balanceOf(user1.address);
      await registry.connect(user1).submitCycle(cycleId, totalSRU, timestamp, merkleRoot, sig);
      const balAfter = await token.balanceOf(user1.address);
      expect(balAfter - balBefore).to.equal(ethers.parseEther("10"));
    });

    it("should emit CycleSubmitted event", async function () {
      const sig = await signCycle(signer, cycleId, totalSRU, timestamp, merkleRoot);
      await expect(
        registry.connect(user1).submitCycle(cycleId, totalSRU, timestamp, merkleRoot, sig)
      )
        .to.emit(registry, "CycleSubmitted")
        .withArgs(cycleId, totalSRU, timestamp, merkleRoot, user1.address);
    });

    it("should revert if cycleId is not greater than lastCycleId", async function () {
      const sig1 = await signCycle(signer, 1, totalSRU, timestamp, merkleRoot);
      await registry.connect(user1).submitCycle(1, totalSRU, timestamp, merkleRoot, sig1);

      const sig2 = await signCycle(signer, 1, totalSRU, timestamp, merkleRoot);
      await expect(
        registry.connect(user1).submitCycle(1, totalSRU, timestamp, merkleRoot, sig2)
      ).to.be.revertedWith("Cycle already used or invalid");
    });

    it("should revert with invalid signature (wrong signer)", async function () {
      const sig = await signCycle(user1, cycleId, totalSRU, timestamp, merkleRoot);
      await expect(
        registry.connect(user1).submitCycle(cycleId, totalSRU, timestamp, merkleRoot, sig)
      ).to.be.revertedWith("Invalid signature");
    });

    it("should revert with tampered data", async function () {
      const sig = await signCycle(signer, cycleId, totalSRU, timestamp, merkleRoot);
      const tamperedSRU = ethers.parseEther("999");
      await expect(
        registry.connect(user1).submitCycle(cycleId, tamperedSRU, timestamp, merkleRoot, sig)
      ).to.be.revertedWith("Invalid signature");
    });

    it("should accept sequential cycle IDs", async function () {
      for (let i = 1; i <= 3; i++) {
        const root = ethers.keccak256(ethers.toUtf8Bytes(`root${i}`));
        const sig = await signCycle(signer, i, totalSRU, timestamp + i, root);
        await registry.connect(user1).submitCycle(i, totalSRU, timestamp + i, root, sig);
      }
      expect(await registry.lastCycleId()).to.equal(3);
    });

    it("should allow non-sequential (skipping) cycle IDs", async function () {
      const sig1 = await signCycle(signer, 1, totalSRU, timestamp, merkleRoot);
      await registry.connect(user1).submitCycle(1, totalSRU, timestamp, merkleRoot, sig1);

      const root5 = ethers.keccak256(ethers.toUtf8Bytes("root5"));
      const sig5 = await signCycle(signer, 5, totalSRU, timestamp, root5);
      await registry.connect(user1).submitCycle(5, totalSRU, timestamp, root5, sig5);
      expect(await registry.lastCycleId()).to.equal(5);
    });

    it("should revert if registry has insufficient reward tokens", async function () {
      const emptyRegistry = await (
        await ethers.getContractFactory("ProofRegistryWithSigner")
      ).deploy(owner.address, signer.address, await token.getAddress());

      const sig = await signCycle(signer, cycleId, totalSRU, timestamp, merkleRoot);
      await expect(
        emptyRegistry.connect(user1).submitCycle(cycleId, totalSRU, timestamp, merkleRoot, sig)
      ).to.be.reverted;
    });
  });

  describe("Admin functions", function () {
    it("should allow owner to update signer", async function () {
      await registry.updateSigner(user1.address);
      expect(await registry.signer()).to.equal(user1.address);
    });

    it("should revert updateSigner from non-owner", async function () {
      await expect(
        registry.connect(user1).updateSigner(user2.address)
      ).to.be.revertedWithCustomError(registry, "OwnableUnauthorizedAccount");
    });

    it("should allow owner to update reward token", async function () {
      await registry.updateRewardToken(user1.address);
      expect(await registry.rewardToken()).to.equal(user1.address);
    });

    it("should revert updateRewardToken from non-owner", async function () {
      await expect(
        registry.connect(user1).updateRewardToken(user2.address)
      ).to.be.revertedWithCustomError(registry, "OwnableUnauthorizedAccount");
    });

    it("should allow owner to update reward amount", async function () {
      await registry.updateRewardAmount(ethers.parseEther("20"));
      expect(await registry.rewardAmount()).to.equal(ethers.parseEther("20"));
    });

    it("should revert updateRewardAmount from non-owner", async function () {
      await expect(
        registry.connect(user1).updateRewardAmount(100)
      ).to.be.revertedWithCustomError(registry, "OwnableUnauthorizedAccount");
    });

    it("should use new signer after update", async function () {
      await registry.updateSigner(user2.address);

      const cycleId = 1;
      const totalSRU = ethers.parseEther("100");
      const timestamp = 1700000000;
      const merkleRoot = ethers.keccak256(ethers.toUtf8Bytes("root1"));

      // Old signer should fail
      const oldSig = await signCycle(signer, cycleId, totalSRU, timestamp, merkleRoot);
      await expect(
        registry.connect(user1).submitCycle(cycleId, totalSRU, timestamp, merkleRoot, oldSig)
      ).to.be.revertedWith("Invalid signature");

      // New signer should work
      const newSig = await signCycle(user2, cycleId, totalSRU, timestamp, merkleRoot);
      await registry.connect(user1).submitCycle(cycleId, totalSRU, timestamp, merkleRoot, newSig);
      expect(await registry.lastCycleId()).to.equal(cycleId);
    });
  });
});
