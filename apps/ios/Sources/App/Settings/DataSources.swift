import Foundation

struct DataSource {
    let name: String
    let what: String
    var url: String?

    static var all: [DataSource] {
        [
            DataSource(name: L("NUS shuttle feed"), what: L("Shuttle bus times")),
            DataSource(
                name: "LTA DataMall", what: L("Public bus times · Singapore Open Data Licence"),
                url: "https://datamall.lta.gov.sg/content/datamall/en/SingaporeOpenDataLicence.html"),
            DataSource(
                name: "OpenStreetMap", what: L("Map and walking routes · Open Database License"),
                url: "https://www.openstreetmap.org/copyright"),
            DataSource(name: "NUSMods", what: L("Your timetable"), url: "https://nusmods.com"),
        ]
    }

    static var usePolicy: AttributedString {
        let policy = L("NUS Acceptable Use Policy for IT Resources")
        var text = AttributedString(L("Use terminus in line with the %@.", policy))
        if let range = text.range(of: policy) {
            text[range].link = URL(string: "https://nus.edu.sg/registrar/docs/info/registration-guides/aup-form.pdf")
            text[range].underlineStyle = .single
        }
        return text
    }
}
