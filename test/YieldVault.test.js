const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("YieldVault", function () {
  let vault, token, registry;
  let owner, signer, user1, user2;

  async function signCycle(signerWallet, cycleId, totalSRU, timestamp, merkleRoot) {
    const hash = ethers.solidityPackedKeccak256(
      ["uint256", "uint256", "uint256", "bytes32"],
      [cycleId, totalSRU, timestamp, merkleRoot]
    );
    return signerWallet.signMessage(ethers.getBytes(hash));
  }

  async function submitCycleTo(registry, signerWallet, cycleId, totalSRU) {
    const timestamp = 1700000000 + cycleId;
    const merkleRoot = ethers.keccak256(ethers.toUtf8Bytes(`root${cycleId}`));
    const sig = await signCycle(signerWallet, cycleId, totalSRU, timestamp, merkleRoot);
    await registry.connect(user1).submitCycle(cycleId, totalSRU, timestamp, merkleRoot, sig);
  }

  beforeEach(async function () {
    [owner, signer, user1, user2] = await ethers.getSigners();

    const Token = await ethers.getContractFactory("RideraDailyMint");
    token = await Token.deploy();

    const Registry = await ethers.getContractFactory("ProofRegistryWithSigner");
    registry = await Registry.deploy(owner.address, signer.address, await token.getAddress());

    const Vault = await ethers.getContractFactory("YieldVault");
    vault = await Vault.deploy(owner.address, await token.getAddress(), await registry.getAddress());

    // Fund contracts with tokens
    await token.mint(await registry.getAddress(), ethers.parseEther("100000"));
    await token.mint(await vault.getAddress(), ethers.parseEther("100000"));
  });

  describe("Deployment", function () {
    it("should set the correct owner", async function () {
      expect(await vault.owner()).to.equal(owner.address);
    });

    it("should set the correct reward token", async function () {
      expect(await vault.rewardToken()).to.equal(await token.getAddress());
    });

    it("should set the correct proof registry", async function () {
      expect(await vault.proofRegistry()).to.equal(await registry.getAddress());
    });

    it("should start with lastProcessedCycle = 0", async function () {
      expect(await vault.lastProcessedCycle()).to.equal(0);
    });

    it("should set default caller reward to 10 tokens", async function () {
      expect(await vault.callerReward()).to.equal(ethers.parseEther("10"));
    });
  });

  describe("calculateAPY", function () {
    const cases = [
      { sru: "0", expected: 1300 },
      { sru: "500", expected: 1300 },
      { sru: "501", expected: 1200 },
      { sru: "1000", expected: 1200 },
      { sru: "1001", expected: 1100 },
      { sru: "1300", expected: 1100 },
      { sru: "1301", expected: 1000 },
      { sru: "1400", expected: 1000 },
      { sru: "1401", expected: 900 },
      { sru: "1500", expected: 900 },
      { sru: "1501", expected: 800 },
      { sru: "1600", expected: 800 },
      { sru: "1601", expected: 700 },
      { sru: "1700", expected: 700 },
      { sru: "1701", expected: 600 },
      { sru: "1800", expected: 600 },
      { sru: "1801", expected: 500 },
      { sru: "1900", expected: 500 },
      { sru: "1901", expected: 400 },
      { sru: "5000", expected: 400 },
    ];

    cases.forEach(({ sru, expected }) => {
      it(`should return ${expected} bps for ${sru} SRU`, async function () {
        const result = await vault.calculateAPY(ethers.parseEther(sru));
        expect(result).to.equal(expected);
      });
    });
  });

  describe("processNextCycle", function () {
    it("should process cycle 1 after it is submitted to registry", async function () {
      await submitCycleTo(registry, signer, 1, ethers.parseEther("100"));

      const tx = await vault.connect(user2).processNextCycle();
      expect(await vault.lastProcessedCycle()).to.equal(1);
    });

    it("should store correct APY data", async function () {
      const sru = ethers.parseEther("100");
      await submitCycleTo(registry, signer, 1, sru);
      await vault.connect(user2).processNextCycle();

      const apy = await vault.cycleAPYs(1);
      expect(apy.cycleId).to.equal(1);
      expect(apy.totalSRU).to.equal(sru);
      expect(apy.apyBps).to.equal(1300); // <= 500 SRU => 13%
      expect(apy.processedBy).to.equal(user2.address);
    });

    it("should emit CycleProcessed event", async function () {
      const sru = ethers.parseEther("100");
      await submitCycleTo(registry, signer, 1, sru);

      await expect(vault.connect(user2).processNextCycle())
        .to.emit(vault, "CycleProcessed")
        .withArgs(1, sru, 1300, user2.address);
    });

    it("should reward the caller with tokens", async function () {
      await submitCycleTo(registry, signer, 1, ethers.parseEther("100"));

      const balBefore = await token.balanceOf(user2.address);
      await vault.connect(user2).processNextCycle();
      const balAfter = await token.balanceOf(user2.address);

      expect(balAfter - balBefore).to.equal(ethers.parseEther("10"));
    });

    it("should revert if cycle not yet in registry", async function () {
      await expect(vault.processNextCycle()).to.be.revertedWith(
        "Cycle not yet in registry"
      );
    });

    it("should process multiple cycles sequentially", async function () {
      await submitCycleTo(registry, signer, 1, ethers.parseEther("100"));
      await submitCycleTo(registry, signer, 2, ethers.parseEther("600"));

      await vault.processNextCycle();
      expect(await vault.lastProcessedCycle()).to.equal(1);

      await vault.processNextCycle();
      expect(await vault.lastProcessedCycle()).to.equal(2);
    });

    it("should not skip cycles", async function () {
      await submitCycleTo(registry, signer, 1, ethers.parseEther("100"));
      await submitCycleTo(registry, signer, 2, ethers.parseEther("200"));

      // Process cycle 1
      await vault.processNextCycle();

      // Cycle 2 should be next
      const [, apy] = await vault.processNextCycle.staticCall();
      expect(apy).to.equal(1300n); // 200 SRU <= 500 threshold
    });
  });

  describe("getCycleAPY", function () {
    it("should return APY for a processed cycle", async function () {
      await submitCycleTo(registry, signer, 1, ethers.parseEther("100"));
      await vault.processNextCycle();
      expect(await vault.getCycleAPY(1)).to.equal(1300);
    });

    it("should revert for unprocessed cycle", async function () {
      await expect(vault.getCycleAPY(1)).to.be.revertedWith(
        "Cycle not processed"
      );
    });
  });

  describe("isCycleProcessed", function () {
    it("should return false for unprocessed cycle", async function () {
      expect(await vault.isCycleProcessed(1)).to.equal(false);
    });

    it("should return true for processed cycle", async function () {
      await submitCycleTo(registry, signer, 1, ethers.parseEther("100"));
      await vault.processNextCycle();
      expect(await vault.isCycleProcessed(1)).to.equal(true);
    });
  });

  describe("getPendingCyclesCount", function () {
    it("should return 0 when no cycles submitted", async function () {
      expect(await vault.getPendingCyclesCount()).to.equal(0);
    });

    it("should return correct count of pending cycles", async function () {
      await submitCycleTo(registry, signer, 1, ethers.parseEther("100"));
      await submitCycleTo(registry, signer, 2, ethers.parseEther("200"));
      expect(await vault.getPendingCyclesCount()).to.equal(2);
    });

    it("should decrease after processing", async function () {
      await submitCycleTo(registry, signer, 1, ethers.parseEther("100"));
      await submitCycleTo(registry, signer, 2, ethers.parseEther("200"));
      await vault.processNextCycle();
      expect(await vault.getPendingCyclesCount()).to.equal(1);
    });
  });

  describe("Admin functions", function () {
    it("should allow owner to set caller reward", async function () {
      await vault.setCallerReward(ethers.parseEther("20"));
      expect(await vault.callerReward()).to.equal(ethers.parseEther("20"));
    });

    it("should revert setCallerReward from non-owner", async function () {
      await expect(
        vault.connect(user1).setCallerReward(100)
      ).to.be.revertedWithCustomError(vault, "OwnableUnauthorizedAccount");
    });

    it("should allow owner to set proof registry", async function () {
      await vault.setProofRegistry(user1.address);
      expect(await vault.proofRegistry()).to.equal(user1.address);
    });

    it("should revert setProofRegistry from non-owner", async function () {
      await expect(
        vault.connect(user1).setProofRegistry(user2.address)
      ).to.be.revertedWithCustomError(vault, "OwnableUnauthorizedAccount");
    });

    it("should not pay caller reward when set to 0", async function () {
      await vault.setCallerReward(0);
      await submitCycleTo(registry, signer, 1, ethers.parseEther("100"));

      const balBefore = await token.balanceOf(user2.address);
      await vault.connect(user2).processNextCycle();
      const balAfter = await token.balanceOf(user2.address);
      expect(balAfter - balBefore).to.equal(0);
    });
  });
});
