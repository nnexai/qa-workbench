package org.qa.hybrid;

import android.net.Uri;
import java.io.IOException;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.RSAPublicKeySpec;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** One authorization code sign-in with PKCE S256, state and a signed ID token. Used once. */
final class SignIn {
    private static final String CLIENT = "quiet-hours-android";
    private static final String CALLBACK = Sandbox.ORIGIN + "/callback";
    private static final String SCOPE = "openid reserve";
    private static final long LEEWAY = 120;

    /** Held in memory by the activity and dropped with the web view. */
    static final class Account {
        final String name;
        final String token;

        Account(String name, String token) {
            this.name = name;
            this.token = token;
        }
    }

    static final class Declined extends Exception {}

    private final String state = random();
    private final String nonce = random();
    private final String verifier = random();

    String address() throws GeneralSecurityException {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(ascii(verifier));
        return Uri.parse(Sandbox.ISSUER + "/authorize").buildUpon()
            .appendQueryParameter("response_type", "code")
            .appendQueryParameter("client_id", CLIENT)
            .appendQueryParameter("redirect_uri", CALLBACK)
            .appendQueryParameter("scope", SCOPE)
            .appendQueryParameter("state", state)
            .appendQueryParameter("nonce", nonce)
            .appendQueryParameter("code_challenge", encode(digest))
            .appendQueryParameter("code_challenge_method", "S256")
            .build().toString();
    }

    /** Check the answer in the callback address and exchange its code. Not for the main thread. */
    Account finish(Uri answer) throws IOException, JSONException, GeneralSecurityException, Declined {
        String returned = only(answer, "state");
        if (!MessageDigest.isEqual(ascii(state), ascii(returned))) throw new GeneralSecurityException("state");
        Set<String> names = answer.getQueryParameterNames();
        if (names.equals(Set.of("state", "error"))) throw new Declined();
        if (!names.equals(Set.of("state", "code"))) throw new GeneralSecurityException("answer");

        Map<String, String> form = new LinkedHashMap<>();
        form.put("grant_type", "authorization_code");
        form.put("client_id", CLIENT);
        form.put("redirect_uri", CALLBACK);
        form.put("code", only(answer, "code"));
        form.put("code_verifier", verifier);
        JSONObject tokens = Sandbox.issuerPost("/token", form);
        String token = tokens.getString("access_token");
        if (!"Bearer".equals(tokens.getString("token_type")) || !token.matches("[A-Za-z0-9_-]{20,200}"))
            throw new GeneralSecurityException("token");
        JSONObject claims = verify(tokens.getString("id_token"), Sandbox.issuerGet("/jwks").getJSONArray("keys"));
        return new Account(claims.getString("name"), token);
    }

    private JSONObject verify(String jwt, JSONArray keys) throws GeneralSecurityException, JSONException {
        String[] parts = jwt.split("\\.", -1);
        if (parts.length != 3) throw new GeneralSecurityException("format");
        JSONObject header = json(parts[0]);
        // The algorithm is fixed here. The token cannot choose a weaker one.
        if (!"RS256".equals(header.getString("alg"))) throw new GeneralSecurityException("algorithm");
        Signature check = Signature.getInstance("SHA256withRSA");
        check.initVerify(key(keys, header.getString("kid")));
        check.update(ascii(parts[0] + "." + parts[1]));
        if (!check.verify(decode(parts[2]))) throw new GeneralSecurityException("signature");

        JSONObject claims = json(parts[1]);
        long now = System.currentTimeMillis() / 1000;
        if (!Sandbox.ISSUER.equals(claims.getString("iss")) || !CLIENT.equals(claims.getString("aud"))
                || !nonce.equals(claims.getString("nonce")) || claims.getString("sub").isEmpty()
                || claims.getLong("exp") <= now - LEEWAY || claims.getLong("iat") > now + LEEWAY)
            throw new GeneralSecurityException("claims");
        return claims;
    }

    private static RSAPublicKey key(JSONArray keys, String id) throws GeneralSecurityException, JSONException {
        for (int i = 0; i < keys.length(); i++) {
            JSONObject key = keys.getJSONObject(i);
            if (!id.equals(key.getString("kid")) || !"RSA".equals(key.getString("kty"))) continue;
            BigInteger modulus = new BigInteger(1, decode(key.getString("n")));
            if (modulus.bitLength() < 2048) break;
            return (RSAPublicKey) KeyFactory.getInstance("RSA")
                .generatePublic(new RSAPublicKeySpec(modulus, new BigInteger(1, decode(key.getString("e")))));
        }
        throw new GeneralSecurityException("key");
    }

    private static String only(Uri uri, String name) throws GeneralSecurityException {
        List<String> values = uri.getQueryParameters(name);
        if (values.size() != 1) throw new GeneralSecurityException("answer");
        return values.get(0);
    }

    private static JSONObject json(String part) throws GeneralSecurityException, JSONException {
        return new JSONObject(new String(decode(part), StandardCharsets.UTF_8));
    }

    private static byte[] decode(String text) throws GeneralSecurityException {
        try {
            return Base64.getUrlDecoder().decode(text);
        } catch (IllegalArgumentException e) {
            throw new GeneralSecurityException("encoding");
        }
    }

    private static String encode(byte[] bytes) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private static byte[] ascii(String text) {
        return text.getBytes(StandardCharsets.US_ASCII);
    }

    private static String random() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        return encode(bytes);
    }
}
