const { runSfmraAssistedEnrollment } = require("./sfmraEnrollment");

async function main() {
  const raw = process.env.SFMRA_PROFILE_JSON || "";
  if (!raw) {
    console.error("SFMRA_PROFILE_JSON is required");
    process.exit(1);
  }

  let profile;
  try {
    profile = JSON.parse(raw);
  } catch (e) {
    console.error("Invalid SFMRA_PROFILE_JSON");
    process.exit(1);
  }

  const result = await runSfmraAssistedEnrollment(profile, { closeOnFinish: false });
  if (!result.ok) process.exit(1);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
