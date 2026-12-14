// npm install's prepare step: git uses the repository's own hooks (.githooks/: the secret guard on every commit, its
// message and every push). Workers Builds' checkout is most likely a git clone too, so it's set there as well, harmlessly
// (nothing commits or pushes there); outside a git checkout (a downloaded zip) there's nothing to set.
import { execFileSync } from "node:child_process";

try {
	execFileSync("git", ["rev-parse", "--git-dir"], { stdio: "ignore" });
	execFileSync("git", ["config", "core.hooksPath", ".githooks"]);
	console.log("hooks: git now runs .githooks/ (the secret guard before every commit and push)");
} catch {
	// not a git checkout
}
