"""Submit ten order amounts (cents), poll and check idempotent replay."""

import argparse, os, time, uuid
import httpx


def demo():
    parser = argparse.ArgumentParser()
    parser.add_argument("--key", default="batch-" + uuid.uuid4().hex[:8])
    args = parser.parse_args()
    headers = {
        "Authorization": "Bearer " + os.getenv("TOKEN", "local-demo"),
        "Idempotency-Key": args.key,
    }
    with httpx.Client(
        base_url=os.getenv("API_URL", "http://127.0.0.1:8000"),
        headers=headers,
        trust_env=False,
    ) as client:

        def submit():
            return (
                client.post("/jobs", json={"orders": list(range(100, 1100, 100))})
                .raise_for_status()
                .json()["id"]
            )

        job = submit()
        print("accepted", job, args.key, flush=True)
        for _ in range(240):
            data = client.get("/jobs/" + job).raise_for_status().json()
            print(data["status"], data["generation"], flush=True)
            if data["status"] == "done":
                assert data["result"] == {
                    "count": 10,
                    "total_cents": 5500,
                    "max_cents": 1000,
                }
                assert submit() == job
                print("Replay returned original ID.", data["result"])
                return
            if data["status"] == "dead":
                raise RuntimeError(data["error"])
            time.sleep(0.5)
        raise TimeoutError(job)


if __name__ == "__main__":
    demo()
