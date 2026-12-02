import json, sys, hashlib
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]).resolve()))
import fit_import as F
out = {}
for p in sorted(Path(sys.argv[2]).iterdir()):
    data = p.read_bytes()
    sha = hashlib.sha1(data).hexdigest()
    try:
        fit = F.decode_fit(data)
        acts = F.build_activities(fit, p.name, sha)
        out[p.name] = [{"row": a["row"], "raw": a["raw"], "watts": a["watts"], "np": a["np"],
                        "efforts": {str(k): v for k, v in a["efforts"].items()}, "idx": a["session_index"]} for a in acts]
    except Exception as e:
        out[p.name] = {"error": f"{type(e).__name__}: {e}"}
json.dump(out, open(sys.argv[3], "w"))
for k, v in out.items():
    print(k, v["error"] if isinstance(v, dict) else [(a["row"]["sport_type"], a["row"]["moving_time"], a["row"]["average_watts"]) for a in v])
