from tests.test_relay import isolated, fixture, sql
from shared.jobs import submit
from worker.run import CLIENT, STREAM, GROUP, NAME, publish, consume
import pytest
import redis


@pytest.mark.usefixtures("isolated")
def test_republish_after_loss(monkeypatch):
    job = submit("demo", "recover-outbox", fixture)
    with monkeypatch.context() as patch:

        def disconnected(*args, **kwargs):
            raise redis.ConnectionError("injected")

        patch.setattr(CLIENT, "pipeline", disconnected)
        with pytest.raises(redis.ConnectionError):
            publish()
    assert sql("SELECT sent FROM outbox") == [(None,)]
    assert publish() == 1
    # Simulate lost delivery, without deleting the consumer group.
    CLIENT.xdel(STREAM, CLIENT.xrange(STREAM)[0][0])
    sql("UPDATE outbox SET sent=now()-interval '65 seconds'")
    assert publish() == 1
    CLIENT.xadd(STREAM, {"job": str(job)})
    for msg in CLIENT.xreadgroup(GROUP, NAME, {STREAM: ">"}, count=2)[0][1]:
        consume(msg)
    assert sql("SELECT count(*) FROM results") == [(1,)]
    assert sql("SELECT count(*) FROM attempts") == [(1,)]
