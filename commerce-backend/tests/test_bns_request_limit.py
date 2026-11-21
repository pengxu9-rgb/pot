"""How long Pot waits for each Buy&Ship call, and for all three together."""
import json
import unittest
from urllib.request import Request

from pokemon_index import bns_transport
from pokemon_index.bns_transport import BNS_PATHS, BNS_REQUEST_SECONDS, BNS_TOTAL_SECONDS, OneShotBNSSender, ProbeError

BASE = "https://bns.example"
QUOTE = json.dumps({"items": [{"reference_id": "r", "variant_key": "v", "quantity": 1}],
                    "destination": {"country": "US", "state": "CA"}, "currency": "USD"}).encode()


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


BODIES = (b"grant_type=client_credentials", b'{"url": "https://shop.example/p"}', QUOTE)


def sender_for(takes, *, deadline=None, given=None):
    """A sender whose call i takes takes[i] seconds (an exception instance is raised instead)."""
    clock, given = Clock(), [] if given is None else given

    def transport(request, *, timeout, max_bytes):
        given.append(timeout)
        took = takes[len(given) - 1]
        if isinstance(took, BaseException):
            raise took
        clock.now += took
        return {"status": 200, "body": b'{"access_token": "T", "expires_in": 3600}'}

    return OneShotBNSSender(BASE, authorized=True, transport=transport, monotonic=clock,
                            deadline=None if deadline is None else clock.now + deadline)


def run(takes, *, deadline=None):
    """Send token, resolve and quote. Returns the timeouts each call was given."""
    given = []
    sender = sender_for(takes, deadline=deadline, given=given)
    for path, body in zip(BNS_PATHS, BODIES):
        sender(Request(BASE + path, data=body, method="POST"))
    return given


class BNSRequestLimitTests(unittest.TestCase):
    def test_limits(self):
        # Sandbox, 2026-11-20: a first-time resolve took 5.3 s and a quote 5.6 s.
        self.assertEqual((BNS_REQUEST_SECONDS, BNS_TOTAL_SECONDS), (10, 18))
        self.assertGreater(BNS_REQUEST_SECONDS, 5.6)
        self.assertLessEqual(BNS_REQUEST_SECONDS, BNS_TOTAL_SECONDS)

    def test_calls_slower_than_5_s_still_finish(self):
        self.assertEqual(run([0.5, 5.3, 5.6]), [10, 10, 10])

    def test_each_call_gets_at_most_what_is_left_of_the_total(self):
        given = run([0.5, 9.5, 1])
        self.assertEqual(given[:2], [10, 10])
        self.assertAlmostEqual(given[2], 18 - 10, places=6)

    def test_a_caller_deadline_shorter_than_the_total_wins(self):
        given = run([1, 1, 1], deadline=7)
        self.assertEqual([round(t, 6) for t in given], [7, 6, 5])

    def test_a_caller_deadline_never_extends_the_total(self):
        given = run([0.5, 9.5, 1], deadline=60)
        self.assertAlmostEqual(given[2], 8, places=6)

    def test_a_call_that_ends_after_the_total_fails_and_nothing_more_is_sent(self):
        given = []
        sender = sender_for([8, 10, 1], given=given)
        sender(Request(BASE + BNS_PATHS[0], data=BODIES[0], method="POST"))
        with self.assertRaises(ProbeError) as caught:
            sender(Request(BASE + BNS_PATHS[1], data=BODIES[1], method="POST"))
        self.assertEqual(caught.exception.code, "bns_request_deadline")
        with self.assertRaises(ProbeError) as caught:
            sender(Request(BASE + BNS_PATHS[2], data=BODIES[2], method="POST"))
        self.assertEqual(caught.exception.code, "bns_request_deadline")
        self.assertEqual((given, sender.requests), ([10, 10], list(BNS_PATHS[:2])))

    def test_a_call_that_times_out_is_a_time_limit_not_an_unreadable_answer(self):
        import socket
        for error in (TimeoutError("timed out"), socket.timeout("timed out")):
            given = []
            sender = sender_for([0.5, error], given=given)
            sender(Request(BASE + BNS_PATHS[0], data=BODIES[0], method="POST"))
            with self.assertRaises(ProbeError) as caught:
                sender(Request(BASE + BNS_PATHS[1], data=BODIES[1], method="POST"))
            self.assertEqual(caught.exception.code, "bns_request_deadline")
            self.assertIsNone(caught.exception.__cause__)

    def test_the_preview_worker_reports_a_timed_out_call_as_a_retryable_time_limit(self):
        from pokemon_index.bns_errors import refusal
        self.assertTrue(refusal("bns_request_deadline")["retryable"])
        self.assertEqual(refusal("bns_request_deadline")["code"], "bns_request_deadline")

    def test_other_transport_errors_are_unchanged(self):
        sender = sender_for([0.5, ConnectionResetError("reset")])
        sender(Request(BASE + BNS_PATHS[0], data=BODIES[0], method="POST"))
        with self.assertRaises(ConnectionResetError):
            sender(Request(BASE + BNS_PATHS[1], data=BODIES[1], method="POST"))


if __name__ == "__main__":
    unittest.main()
