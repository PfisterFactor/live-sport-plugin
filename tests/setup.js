// Without a key, DashPayload persists a generated one under the user's state directory.
process.env.DASH_SIGN_SECRET ||= 'unit-test-dash-signing-key';
