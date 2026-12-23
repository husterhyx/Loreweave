use super::*;

pub(super) fn exercise(project: &str, op: &impl Fn(&str, Value) -> Value) {
    let flag = op("create_document", json!({"title":"两把钥匙","kind":"flag","content":{"type":"doc","content":[
        {"type":"flagPlan","attrs":{"id":"left","phase":"setup","title":"左钥匙"}},
        {"type":"flagPlan","attrs":{"id":"right","phase":"setup","title":"右钥匙"}},
        {"type":"flagPlan","attrs":{"id":"attempt","phase":"payoff","title":"试开","setupIds":["left","right"]}},
        {"type":"flagPlan","attrs":{"id":"open","phase":"payoff","title":"开门","stage":true,"setupIds":["left","right"]}}
    ]}}))["documentId"].clone();
    let body = op("create_document", json!({"title":"门口","kind":"body","content":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"试开门锁。"}]}]}}))["documentId"].clone();
    let report = || {
        execute(
            "get_references",
            &json!({"projectId":project,"documentId":flag,"flagReport":true,"includePlans":true}),
        )
        .unwrap()
    };
    let semantic = || {
        execute(
            "read_document",
            &json!({"projectId":project,"documentId":body,"mode":"semantic"}),
        )
        .unwrap()
    };
    for key in ["left", "right"] {
        op(
            "insert_flag",
            json!({"documentId":body,"targetId":flag,"blockIndex":0,"phase":"setup","planId":key,"stage":false}),
        );
    }
    let partial = op(
        "insert_flag",
        json!({"documentId":body,"targetId":flag,"blockIndex":0,"phase":"payoff","planId":"attempt","stage":true,"setupIds":["left","right"]}),
    );
    let first = report();
    assert_eq!(first["pending"], 2);
    assert_eq!(first["resolved"], 0);
    assert_eq!(first["items"][2]["stage"], true);
    assert_eq!(first["items"][2]["tokenId"], partial["tokenId"]);
    let end = op(
        "insert_flag",
        json!({"documentId":body,"targetId":flag,"blockIndex":0,"phase":"payoff","planId":"open","stage":false}),
    );
    let complete = report();
    assert_eq!(complete["items"][2]["stage"], true);
    assert_eq!(complete["items"][3]["stage"], false);
    assert_eq!(complete["resolved"], 2);
    assert_eq!(complete["pending"], 0);
    let refs = semantic()["refs"].clone();
    assert_eq!(refs[3]["stageExplicit"], true);
    assert_eq!(refs[3]["stage"], false);
    let change = |stage: Value| {
        op(
            "update_flag",
            json!({"documentId":body,"tokenId":end["tokenId"],"stage":stage}),
        )
    };
    change(Value::Null);
    let inherited = report();
    assert_eq!(inherited["pending"], 2);
    assert_eq!(inherited["items"][3]["stage"], true);
    assert_ne!(inherited["digest"], complete["digest"]);
    change(json!(false));
    assert_eq!(report()["resolved"], 2);
    change(json!(true));
    assert_eq!(report()["pending"], 2);
    op(
        "update_flag",
        json!({"documentId":body,"tokenId":end["tokenId"],"planId":"attempt"}),
    );
    let repeated = report();
    assert_eq!(repeated["resolved"], 2);
    assert_eq!(repeated["items"][3]["repeat"], true);
    assert_eq!(repeated["items"][3]["setupIds"], json!(["left", "right"]));
    assert_eq!(repeated["items"][3]["stage"], false);

    // A scene can settle one question while leaving the other open. The
    // shared plan stays intact when each marker names its own setup.
    for (token, setup, stage) in [(&partial["tokenId"], "left", true), (&end["tokenId"], "right", false)] {
        op(
            "update_flag",
            json!({"documentId":body,"tokenId":token,"setupIds":[setup],"stage":stage}),
        );
    }
    let mixed = report();
    assert_eq!(mixed["pending"], 1);
    assert_eq!(mixed["resolved"], 1);
    assert_eq!(mixed["items"][0]["status"], "stage");
    assert_eq!(mixed["items"][1]["status"], "resolved");
    assert_eq!(mixed["items"][2]["setupIds"], json!(["left"]));
    assert_eq!(mixed["items"][3]["setupIds"], json!(["right"]));
    let shared = mixed["items"].as_array().unwrap().iter()
        .find(|row| row["plan"]["id"] == "attempt").unwrap();
    assert_eq!(shared["plan"]["setupIds"], json!(["left", "right"]));
}
