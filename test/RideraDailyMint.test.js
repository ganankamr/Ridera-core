const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("RideraDailyMint", function () {
  let token;
  let owner, user1, user2;

  beforeEach(async function () {
    [owner, user1, user2] = await ethers.getSigners();

    const Token = await ethers.getContractFactory("RideraDailyMint");
    token = await Token.deploy();
  });

  describe("Deployment", function () {
    it("should set the correct token name and symbol", async function () {
      expect(await token.name()).to.equal("Ridera Test Token");
      expect(await token.symbol()).to.equal("RDRT");
    });

    it("should set the deployer as owner", async function () {
      expect(await token.owner()).to.equal(owner.address);
    });

    it("should initialize with zero total supply", async function () {
      expect(await token.totalSupply()).to.equal(0);
    });

    it("should set default dailyAmount to 550 tokens", async function () {
      expect(await token.dailyAmount()).to.equal(ethers.parseEther("550"));
    });

    it("should set default cooldown to 24 hours", async function () {
      expect(await token.cooldown()).to.equal(24 * 60 * 60);
    });
  });

  describe("claimDaily", function () {
    it("should allow first-time claim", async function () {
      await token.connect(user1).claimDaily();
      expect(await token.balanceOf(user1.address)).to.equal(
        ethers.parseEther("550")
      );
    });

    it("should update lastClaim timestamp", async function () {
      await token.connect(user1).claimDaily();
      const lastClaim = await token.lastClaim(user1.address);
      expect(lastClaim).to.be.gt(0);
    });

    it("should revert if claimed within cooldown", async function () {
      await token.connect(user1).claimDaily();
      await expect(
        token.connect(user1).claimDaily()
      ).to.be.revertedWith("Already claimed. Try again later.");
    });

    it("should allow claiming again after cooldown expires", async function () {
      await token.connect(user1).claimDaily();
      await time.increase(24 * 60 * 60);
      await token.connect(user1).claimDaily();
      expect(await token.balanceOf(user1.address)).to.equal(
        ethers.parseEther("1100")
      );
    });

    it("should allow multiple users to claim independently", async function () {
      await token.connect(user1).claimDaily();
      await token.connect(user2).claimDaily();
      expect(await token.balanceOf(user1.address)).to.equal(
        ethers.parseEther("550")
      );
      expect(await token.balanceOf(user2.address)).to.equal(
        ethers.parseEther("550")
      );
    });

    it("should not allow claiming 2 seconds before cooldown ends", async function () {
      await token.connect(user1).claimDaily();
      // increase by cooldown - 2: next block timestamp = lastClaim + cooldown - 1
      await time.increase(24 * 60 * 60 - 2);
      await expect(
        token.connect(user1).claimDaily()
      ).to.be.revertedWith("Already claimed. Try again later.");
    });
  });

  describe("mint (owner-only)", function () {
    it("should allow owner to mint to any address", async function () {
      await token.mint(user1.address, ethers.parseEther("1000"));
      expect(await token.balanceOf(user1.address)).to.equal(
        ethers.parseEther("1000")
      );
    });

    it("should revert when non-owner calls mint", async function () {
      await expect(
        token.connect(user1).mint(user2.address, ethers.parseEther("100"))
      ).to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount");
    });

    it("should increase total supply", async function () {
      await token.mint(user1.address, ethers.parseEther("500"));
      expect(await token.totalSupply()).to.equal(ethers.parseEther("500"));
    });
  });

  describe("setDailyAmount (owner-only)", function () {
    it("should allow owner to change daily amount", async function () {
      await token.setDailyAmount(ethers.parseEther("1000"));
      expect(await token.dailyAmount()).to.equal(ethers.parseEther("1000"));
    });

    it("should revert when non-owner calls setDailyAmount", async function () {
      await expect(
        token.connect(user1).setDailyAmount(ethers.parseEther("1000"))
      ).to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount");
    });

    it("should affect subsequent claims", async function () {
      await token.setDailyAmount(ethers.parseEther("100"));
      await token.connect(user1).claimDaily();
      expect(await token.balanceOf(user1.address)).to.equal(
        ethers.parseEther("100")
      );
    });
  });

  describe("setCooldown (owner-only)", function () {
    it("should allow owner to change cooldown", async function () {
      await token.setCooldown(12 * 60 * 60);
      expect(await token.cooldown()).to.equal(12 * 60 * 60);
    });

    it("should revert when non-owner calls setCooldown", async function () {
      await expect(
        token.connect(user1).setCooldown(100)
      ).to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount");
    });

    it("should allow claiming sooner with reduced cooldown", async function () {
      await token.setCooldown(60); // 1 minute
      await token.connect(user1).claimDaily();
      await time.increase(60);
      await token.connect(user1).claimDaily();
      expect(await token.balanceOf(user1.address)).to.equal(
        ethers.parseEther("1100")
      );
    });
  });
});
