# frozen_string_literal: true

# F12 Off Duty native messaging host.
class Fod < Formula
  desc "F12 Off Duty native messaging host"
  homepage "https://github.com/PuTongjian/f12-off-duty"

  arch = Hardware::CPU.arm? ? "arm64" : "x64"
  checksum = if Hardware::CPU.arm?
    "7bbcabccee9e84588162d73d6a8deb99a21f97bb18940cf2a71ea3f4d42e904c"
  else
    "8c84030ea57a760d7d96d53b4a69ef1bb7d5ac4a5cb16ad31008e2a0cb4ce97c"
  end
  url "https://github.com/PuTongjian/f12-off-duty/releases/download/v0.1.1/fod-darwin-#{arch}.tar.gz"
  version "0.1.1"
  sha256 checksum

  def install
    bin.install Dir["fod-darwin-*"].first => "fod"
  end

  test do
    assert_match "Chrome registration:", shell_output("#{bin}/fod doctor 2>&1", 1)
  end
end
